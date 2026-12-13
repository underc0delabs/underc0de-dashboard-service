import test from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { previewImageHandler } from "../../infrastructure/FeedRoutes.js";
import { toPublicPreview } from "./linkPreviewService.js";
import {
  isCacheFresh,
  parsePreviewId,
  PREVIEW_IMAGE_FAIL_TTL_MS,
  PREVIEW_IMAGE_OK_TTL_MS,
  PreviewImageService,
  previewImageProxyUrl,
  publicApiOrigin,
  validateImageBytes,
  type CachedPreviewImage,
  type PreviewImageSource,
  type PreviewImageStore,
} from "./previewImage.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000308060000001f15c489", "hex");
const GIF = Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.from([4, 0, 5, 0]), Buffer.alloc(10)]);
const SVG = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
const HTML = Buffer.from("<!doctype html><html><script>alert(1)</script></html>");

const fakeStore = (preview: PreviewImageSource | null) => {
  const cache = new Map<number, CachedPreviewImage>();
  const store: PreviewImageStore & { saves: number } = {
    saves: 0,
    async findPreview(id) {
      return preview && preview.previewId === id ? preview : null;
    },
    async findCached(id) {
      return cache.get(id) ?? null;
    },
    async saveCached(entry) {
      store.saves += 1;
      cache.set(entry.previewId, entry);
    },
  };
  return { store, cache };
};

test("toPublicPreview: imageUrl es la URL de nuestro proxy, nunca la del sitio", () => {
  const p = toPublicPreview({
    id: 42,
    url: "https://evil.example/post",
    title: "t",
    description: null,
    imageUrl: "https://evil.example/grabber.png",
    siteName: null,
    ok: true,
    fetchedAt: new Date(),
  });
  assert.ok(p);
  assert.equal(p.imageUrl, previewImageProxyUrl(42));
  assert.match(p.imageUrl ?? "", /\/api\/v1\/feed\/link-previews\/42\/image$/);
  assert.ok(!JSON.stringify(p).includes("grabber"));
  const noImage = toPublicPreview({ id: 7, url: "https://x.com/", title: "t", description: null, imageUrl: null, siteName: null, ok: true, fetchedAt: new Date() });
  assert.equal(noImage?.imageUrl, null);
});

test("publicApiOrigin usa PUBLIC_WEB_BASE_URL (sin / final ni /api/v1) o el default", () => {
  assert.equal(publicApiOrigin({}), "https://api.underc0de.net");
  assert.equal(publicApiOrigin({ PUBLIC_WEB_BASE_URL: "https://api.test.org/" }), "https://api.test.org");
  assert.equal(publicApiOrigin({ PUBLIC_WEB_BASE_URL: "https://api.test.org/api/v1" }), "https://api.test.org");
  assert.equal(publicApiOrigin({ PUBLIC_WEB_BASE_URL: "javascript:alert(1)" }), "https://api.underc0de.net");
  assert.equal(previewImageProxyUrl(5, "https://a.b"), "https://a.b/api/v1/feed/link-previews/5/image");
});

test("parsePreviewId solo acepta enteros positivos razonables", () => {
  assert.equal(parsePreviewId("12"), 12);
  for (const bad of ["0", "-1", "01", "1.5", "abc", "99999999999", "1e3", "", undefined, 3]) {
    assert.equal(parsePreviewId(bad), null, String(bad));
  }
});

test("validateImageBytes: solo jpeg/png/gif/webp por magic bytes; nunca SVG ni HTML", () => {
  assert.equal(validateImageBytes(PNG)?.contentType, "image/png");
  assert.equal(validateImageBytes(GIF)?.contentType, "image/gif");
  assert.equal(validateImageBytes(SVG), null);
  assert.equal(validateImageBytes(HTML), null);
  assert.equal(validateImageBytes(Buffer.alloc(0)), null);
  assert.equal(validateImageBytes(Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])), null);
});

test("isCacheFresh: 7 días si salió bien, 1 día si falló, y se invalida si cambió el og:image", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  const base = { previewId: 1, contentType: "image/png", bytes: PNG, sourceUrl: "https://x.com/a.png" };
  const ok = (ageMs: number) => ({ ...base, ok: true, fetchedAt: new Date(now.getTime() - ageMs) });
  const bad = (ageMs: number) => ({ ...base, ok: false, fetchedAt: new Date(now.getTime() - ageMs) });
  assert.equal(isCacheFresh(ok(PREVIEW_IMAGE_OK_TTL_MS - 1000), "https://x.com/a.png", now), true);
  assert.equal(isCacheFresh(ok(PREVIEW_IMAGE_OK_TTL_MS + 1000), "https://x.com/a.png", now), false);
  assert.equal(isCacheFresh(bad(PREVIEW_IMAGE_FAIL_TTL_MS - 1000), "https://x.com/a.png", now), true);
  assert.equal(isCacheFresh(bad(PREVIEW_IMAGE_FAIL_TTL_MS + 1000), "https://x.com/a.png", now), false);
  assert.equal(isCacheFresh(ok(1000), "https://x.com/otra.png", now), false);
});

test("PreviewImageService: baja una vez, guarda y sirve de la caché", async () => {
  const { store } = fakeStore({ previewId: 3, imageUrl: "https://x.com/a.png", ok: true });
  let fetches = 0;
  const svc = PreviewImageService(store, {
    fetchImage: async (url, opts) => {
      fetches += 1;
      assert.equal(url, "https://x.com/a.png");
      assert.equal(opts?.maxBytes, 2 * 1024 * 1024);
      return { body: PNG, contentType: "application/octet-stream", finalUrl: url };
    },
  });
  const [a, b] = await Promise.all([svc.get(3), svc.get(3)]);
  assert.equal(a?.contentType, "image/png");
  assert.ok(b?.bytes.equals(PNG));
  assert.equal((await svc.get(3))?.contentType, "image/png");
  assert.equal(fetches, 1);
  assert.equal(store.saves, 1);
});

test("PreviewImageService: el Content-Type sale de los bytes, no del sitio; SVG con header de PNG se rechaza y se recuerda", async () => {
  const { store, cache } = fakeStore({ previewId: 4, imageUrl: "https://x.com/a.png", ok: true });
  let fetches = 0;
  const svc = PreviewImageService(store, {
    fetchImage: async (url) => {
      fetches += 1;
      return { body: SVG, contentType: "image/png", finalUrl: url };
    },
  });
  assert.equal(await svc.get(4), null);
  assert.equal(await svc.get(4), null);
  assert.equal(fetches, 1);
  assert.equal(cache.get(4)?.ok, false);
  assert.equal(cache.get(4)?.bytes, null);
});

test("PreviewImageService: fallo de red se recuerda; id inexistente, sin imagen o preview fallida no bajan nada", async () => {
  let fetches = 0;
  const failing = async () => {
    fetches += 1;
    throw new Error("blocked-ip");
  };
  const { store } = fakeStore({ previewId: 5, imageUrl: "https://x.com/a.png", ok: true });
  const svc = PreviewImageService(store, { fetchImage: failing });
  assert.equal(await svc.get(5), null);
  assert.equal(await svc.get(5), null);
  assert.equal(fetches, 1);

  assert.equal(await svc.get(999), null);
  const noImg = PreviewImageService(fakeStore({ previewId: 6, imageUrl: null, ok: true }).store, { fetchImage: failing });
  assert.equal(await noImg.get(6), null);
  const notOk = PreviewImageService(fakeStore({ previewId: 7, imageUrl: "https://x.com/a.png", ok: false }).store, { fetchImage: failing });
  assert.equal(await notOk.get(7), null);
  assert.equal(fetches, 1);
});

test("PreviewImageService: pasados 7 días se vuelve a bajar", async () => {
  let now = new Date("2026-12-01T00:00:00Z");
  const { store } = fakeStore({ previewId: 8, imageUrl: "https://x.com/a.png", ok: true });
  let fetches = 0;
  const svc = PreviewImageService(store, {
    now: () => now,
    fetchImage: async (url) => {
      fetches += 1;
      return { body: PNG, contentType: "image/png", finalUrl: url };
    },
  });
  await svc.get(8);
  now = new Date(now.getTime() + PREVIEW_IMAGE_OK_TTL_MS - 60_000);
  await svc.get(8);
  assert.equal(fetches, 1);
  now = new Date(now.getTime() + 120_000);
  await svc.get(8);
  assert.equal(fetches, 2);
});

const mockRes = () => {
  const headers: Record<string, string> = {};
  const out: { status: number; body: unknown; ended: Buffer | null; headers: Record<string, string> } = {
    status: 200,
    body: null,
    ended: null,
    headers,
  };
  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((r) => (resolveDone = r));
  const res = {
    set(k: string, v: string) {
      headers[k.toLowerCase()] = v;
      return res;
    },
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      resolveDone();
      return res;
    },
    end(buf: Buffer) {
      out.ended = buf;
      resolveDone();
      return res;
    },
  };
  return { res: res as unknown as Response, out, done };
};

test("handler: headers exactos al servir la imagen", async () => {
  const handler = previewImageHandler({ get: async () => ({ contentType: "image/png", bytes: PNG }) });
  const { res, out, done } = mockRes();
  handler({ params: { id: "3" } } as unknown as Request, res, () => undefined);
  await done;
  assert.equal(out.status, 200);
  assert.ok(out.ended?.equals(PNG));
  assert.equal(out.headers["content-type"], "image/png");
  assert.equal(out.headers["x-content-type-options"], "nosniff");
  assert.equal(out.headers["content-security-policy"], "default-src 'none'");
  assert.equal(out.headers["cache-control"], "public, max-age=86400");
});

test("handler: 404 para id inválido, inexistente o fallido (con nosniff y CSP igual)", async () => {
  for (const [id, image] of [
    ["abc", null],
    ["9", null],
  ] as const) {
    let asked = false;
    const handler = previewImageHandler({
      get: async () => {
        asked = true;
        return image;
      },
    });
    const { res, out, done } = mockRes();
    handler({ params: { id } } as unknown as Request, res, () => undefined);
    await done;
    assert.equal(out.status, 404);
    assert.equal(out.ended, null);
    assert.equal(out.headers["x-content-type-options"], "nosniff");
    assert.equal(out.headers["content-security-policy"], "default-src 'none'");
    assert.equal(asked, id !== "abc");
  }
});
