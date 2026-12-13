import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import zlib from "node:zlib";
import type { AddressInfo } from "node:net";
import { isAllowedImageContentType, safeFetchHtml, safeFetchImage, SafeFetchError } from "./safeFetch.js";
import { normalizePreviewUrl } from "./urlPolicy.js";

/**
 * Servidor local para probar redirecciones, límites y tipos. Como la política real
 * rechaza 127.0.0.1, los tests que necesitan conectarse inyectan una política que solo
 * permite 127.0.0.1 y un resolver que mapea nombres de prueba.
 */
const withServer = async (handler: http.RequestListener, fn: (port: number) => Promise<void>) => {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(port);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
};

const reason = (r: string) => (e: unknown) => e instanceof SafeFetchError && e.reason === r;

test("normalizePreviewUrl: esquema, puerto, credenciales y largo", () => {
  assert.equal(normalizePreviewUrl("https://underc0de.org/a#x")?.href, "https://underc0de.org/a");
  assert.equal(normalizePreviewUrl("http://x.com:80/")?.href, "http://x.com/");
  assert.ok(normalizePreviewUrl("https://x.com:443/"));
  for (const bad of [
    "ftp://x.com",
    "file:///etc/passwd",
    "gopher://x.com",
    "javascript:alert(1)",
    "http://x.com:8080/",
    "http://x.com:22/",
    "https://user:pass@x.com/",
    "https://user@x.com/",
    `https://x.com/${"a".repeat(2050)}`,
    "no es url",
    42,
  ]) {
    assert.equal(normalizePreviewUrl(bad), null, String(bad));
  }
});

test("con la política real, loopback, metadata y privadas se rechazan antes de conectar", async () => {
  let connected = false;
  await withServer(
    (_req, res) => {
      connected = true;
      res.end("x");
    },
    async () => {
      for (const url of ["http://127.0.0.1/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://[::ffff:127.0.0.1]/", "http://0.0.0.0/"]) {
        await assert.rejects(safeFetchHtml(url), reason("blocked-ip"), url);
      }
      // Un nombre que resuelve a una IP privada también.
      await assert.rejects(
        safeFetchHtml("http://interno.test/", { resolve: async () => [{ address: "10.0.0.5", family: 4 }] }),
        reason("blocked-ip"),
      );
      // Si UNA de las IPs del nombre es privada, se rechaza todo.
      await assert.rejects(
        safeFetchHtml("http://mixto.test/", {
          resolve: async () => [
            { address: "8.8.8.8", family: 4 },
            { address: "127.0.0.1", family: 4 },
          ],
        }),
        reason("blocked-ip"),
      );
    },
  );
  assert.equal(connected, false);
});

test("redirecciones y límites contra un servidor real en el puerto 80 simulado", async (t) => {
  // Para conectar de verdad hace falta un puerto 80/443; si no se puede escuchar en el 80
  // (permisos), se salta. La lógica de validación ya está cubierta arriba.
  const server = http.createServer((req, res) => {
    if (req.url === "/start") {
      res.writeHead(302, { Location: "/final" });
      return res.end();
    }
    if (req.url === "/to-internal") {
      res.writeHead(301, { Location: "http://interno.test/" });
      return res.end();
    }
    if (req.url === "/to-port") {
      res.writeHead(301, { Location: "http://publico.test:8080/" });
      return res.end();
    }
    if (req.url === "/loop") {
      res.writeHead(302, { Location: "/loop" });
      return res.end();
    }
    if (req.url === "/json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end("{}");
    }
    if (req.url === "/big") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.write("<head><title>grande</title></head>");
      const chunk = "x".repeat(64 * 1024);
      const timer = setInterval(() => {
        if (!res.write(chunk)) return;
      }, 1);
      res.on("close", () => clearInterval(timer));
      return;
    }
    if (req.url === "/gzip-bomb") {
      res.writeHead(200, { "Content-Type": "text/html", "Content-Encoding": "gzip" });
      return res.end(zlib.gzipSync(Buffer.concat([Buffer.from("<head><title>bomba</title></head>"), Buffer.alloc(20 * 1024 * 1024, 32)])));
    }
    if (req.url === "/slow") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.write("<head>");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<head><title>ok ${req.url}</title></head>`);
  });
  const listening = await new Promise<boolean>((r) => {
    server.once("error", () => r(false));
    server.listen(80, "127.0.0.1", () => r(true));
  });
  if (!listening) {
    t.skip("no se puede escuchar en 127.0.0.1:80");
    return;
  }
  const opts = {
    isAllowedIp: (ip: string) => ip === "127.0.0.1" || ip === "::ffff:127.0.0.1",
    resolve: async (host: string) => (host === "interno.test" ? [{ address: "10.0.0.1", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]),
  };
  try {
    const ok = await safeFetchHtml("http://publico.test/start", opts);
    assert.equal(ok.finalUrl, "http://publico.test/final");
    assert.match(ok.html, /ok \/final/);
    await assert.rejects(safeFetchHtml("http://publico.test/to-internal", opts), reason("blocked-ip"));
    await assert.rejects(safeFetchHtml("http://publico.test/to-port", opts), reason("bad-redirect"));
    await assert.rejects(safeFetchHtml("http://publico.test/loop", opts), reason("too-many-redirects"));
    await assert.rejects(safeFetchHtml("http://publico.test/json", opts), reason("not-html"));
    const big = await safeFetchHtml("http://publico.test/big", { ...opts, maxBytes: 200_000 });
    assert.ok(big.html.length <= 200_000);
    const bomb = await safeFetchHtml("http://publico.test/gzip-bomb", { ...opts, maxBytes: 100_000 });
    assert.ok(bomb.html.length <= 100_000);
    assert.match(bomb.html, /bomba/);
    const start = Date.now();
    await assert.rejects(safeFetchHtml("http://publico.test/slow", { ...opts, timeoutMs: 300 }), reason("timeout"));
    assert.ok(Date.now() - start < 2000);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("el timeout total también corta un DNS que no responde", async () => {
  const start = Date.now();
  await assert.rejects(
    safeFetchHtml("http://lento.test/", { timeoutMs: 200, resolve: () => new Promise(() => undefined) }),
    reason("timeout"),
  );
  assert.ok(Date.now() - start < 1500);
});

test("safeFetchImage: misma política de IPs (no conecta a internas) y tipos de imagen en el header", async () => {
  for (const url of ["http://127.0.0.1/a.png", "http://169.254.169.254/x.jpg", "http://[::1]/a.gif"]) {
    await assert.rejects(safeFetchImage(url), reason("blocked-ip"), url);
  }
  await assert.rejects(
    safeFetchImage("http://interno.test/a.png", { resolve: async () => [{ address: "192.168.1.10", family: 4 }] }),
    reason("blocked-ip"),
  );
  await assert.rejects(safeFetchImage("ftp://x.com/a.png"), reason("invalid-url"));
  for (const ok of ["image/png", "image/jpeg; charset=binary", "IMAGE/WEBP", "image/gif", "application/octet-stream"]) {
    assert.equal(isAllowedImageContentType(ok), true, ok);
  }
  for (const bad of ["image/svg+xml", "text/html", "text/xml", "", "image/svg", "application/xml", "image/png-x"]) {
    assert.equal(isAllowedImageContentType(bad), false, bad);
  }
});

test("safeFetchImage contra un servidor real en el puerto 80 simulado", async (t) => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
  const server = http.createServer((req, res) => {
    if (req.url === "/img.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      return res.end(png);
    }
    if (req.url === "/redir") {
      res.writeHead(302, { Location: "/img.png" });
      return res.end();
    }
    if (req.url === "/to-internal") {
      res.writeHead(302, { Location: "http://interno.test/img.png" });
      return res.end();
    }
    if (req.url === "/svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      return res.end("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
    }
    if (req.url === "/declared-big") {
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(5 * 1024 * 1024) });
      return res.end();
    }
    if (req.url === "/stream-big") {
      res.writeHead(200, { "Content-Type": "image/png" });
      const chunk = Buffer.alloc(64 * 1024, 1);
      const timer = setInterval(() => res.write(chunk), 1);
      res.on("close", () => clearInterval(timer));
      return;
    }
    if (req.url === "/gzip") {
      res.writeHead(200, { "Content-Type": "image/png", "Content-Encoding": "gzip" });
      return res.end(zlib.gzipSync(png));
    }
    res.writeHead(404);
    res.end();
  });
  const listening = await new Promise<boolean>((r) => {
    server.once("error", () => r(false));
    server.listen(80, "127.0.0.1", () => r(true));
  });
  if (!listening) {
    t.skip("no se puede escuchar en 127.0.0.1:80");
    return;
  }
  const opts = {
    isAllowedIp: (ip: string) => ip === "127.0.0.1" || ip === "::ffff:127.0.0.1",
    resolve: async (host: string) => (host === "interno.test" ? [{ address: "10.0.0.1", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]),
  };
  try {
    const ok = await safeFetchImage("http://publico.test/redir", opts);
    assert.ok(ok.body.equals(png));
    assert.equal(ok.finalUrl, "http://publico.test/img.png");
    await assert.rejects(safeFetchImage("http://publico.test/to-internal", opts), reason("blocked-ip"));
    await assert.rejects(safeFetchImage("http://publico.test/svg", opts), reason("bad-content-type"));
    await assert.rejects(safeFetchImage("http://publico.test/declared-big", opts), reason("too-large"));
    await assert.rejects(safeFetchImage("http://publico.test/stream-big", { ...opts, maxBytes: 300_000 }), reason("too-large"));
    await assert.rejects(safeFetchImage("http://publico.test/gzip", opts), reason("unsupported-encoding"));
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
