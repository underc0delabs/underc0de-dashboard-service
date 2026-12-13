import test from "node:test";
import assert from "node:assert/strict";
import { ImgurClient, ImgurError, parseClientIds, type ImgurHttp } from "./imgurClient.js";

const okBody = { data: { link: "https://i.imgur.com/AbCdE12.jpg", deletehash: "dEl3t3HaSh99", width: 1200, height: 800 } };

const fakeHttp = (statuses: number[], data: unknown = okBody) => {
  const calls: Array<{ auth: string; url: string }> = [];
  const http: ImgurHttp = {
    async post(url, _body, headers) {
      calls.push({ auth: headers.Authorization, url });
      const status = statuses.shift() ?? 500;
      return { status, data: status === 200 ? data : null };
    },
    async delete(url, headers) {
      calls.push({ auth: headers.Authorization, url });
      return { status: statuses.shift() ?? 500, data: null };
    },
  };
  return { http, calls };
};

const quiet = { warn: () => undefined };

test("parseClientIds: separa por coma y descarta basura", () => {
  assert.deepEqual(parseClientIds(" abc123def , ,x, 0123456789abcdef "), ["abc123def", "0123456789abcdef"]);
  assert.deepEqual(parseClientIds(undefined), []);
});

test("sin client ids: not-configured", async () => {
  const client = ImgurClient({ clientIds: () => [], http: fakeHttp([]).http, logger: quiet });
  await assert.rejects(client.upload(Buffer.from("x")), (e) => e instanceof ImgurError && e.kind === "not-configured");
});

test("rota de client id ante 429/403/5xx y usa Client-ID", async () => {
  const { http, calls } = fakeHttp([429, 503, 200]);
  const client = ImgurClient({ clientIds: () => ["idaaaaaa", "idbbbbbb", "idcccccc"], http, logger: quiet });
  const res = await client.upload(Buffer.from("img"));
  assert.deepEqual(res, { url: "https://i.imgur.com/AbCdE12.jpg", deleteHash: "dEl3t3HaSh99", width: 1200, height: 800 });
  assert.deepEqual(calls.map((c) => c.auth), ["Client-ID idaaaaaa", "Client-ID idbbbbbb", "Client-ID idcccccc"]);
  assert.ok(calls.every((c) => c.url === "https://api.imgur.com/3/image"));
});

test("un 400 no se reintenta y si todos fallan es failed", async () => {
  const one = fakeHttp([400]);
  const c1 = ImgurClient({ clientIds: () => ["idaaaaaa", "idbbbbbb"], http: one.http, logger: quiet });
  await assert.rejects(c1.upload(Buffer.from("x")), (e) => e instanceof ImgurError && e.kind === "failed");
  assert.equal(one.calls.length, 1);
  const all = fakeHttp([500, 403]);
  const c2 = ImgurClient({ clientIds: () => ["idaaaaaa", "idbbbbbb"], http: all.http, logger: quiet });
  await assert.rejects(c2.upload(Buffer.from("x")), (e) => e instanceof ImgurError && e.kind === "failed");
  assert.equal(all.calls.length, 2);
});

test("respuesta con link que no es de i.imgur.com se rechaza", async () => {
  const { http } = fakeHttp([200], { data: { link: "https://evil.com/a.jpg", deletehash: "abcdefgh" } });
  const client = ImgurClient({ clientIds: () => ["idaaaaaa"], http, logger: quiet });
  await assert.rejects(client.upload(Buffer.from("x")), (e) => e instanceof ImgurError && e.kind === "failed");
});

test("los logs nunca incluyen client ids ni deletehash", async () => {
  const lines: string[] = [];
  const logger = { warn: (...args: unknown[]) => lines.push(args.map(String).join(" ")) };
  const { http } = fakeHttp([429, 429, 500, 500]);
  const client = ImgurClient({ clientIds: () => ["secretid1", "secretid2"], http, logger });
  await assert.rejects(client.upload(Buffer.from("x")));
  await client.remove("hashsecreto1");
  assert.ok(lines.length > 0);
  assert.ok(lines.every((l) => !l.includes("secretid") && !l.includes("hashsecreto")));
});

test("remove: 200 o 404 cuentan como borrado; deletehash inválido no se envía", async () => {
  const { http, calls } = fakeHttp([200, 404]);
  const client = ImgurClient({ clientIds: () => ["idaaaaaa"], http, logger: quiet });
  assert.equal(await client.remove("abcdefgh"), true);
  assert.equal(await client.remove("abcdefgh"), true);
  assert.equal(await client.remove("../../x"), false);
  assert.equal(calls.length, 2);
});
