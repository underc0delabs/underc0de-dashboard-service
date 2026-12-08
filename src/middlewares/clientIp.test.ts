import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { clientIpKey } from "./clientIp.js";
import { createSimpleWindowRateLimiter } from "./simpleApiRateLimiter.js";

test("clientIpKey: IPv4, IPv4 mapeada e IPv6 agrupada por /64", () => {
  assert.equal(clientIpKey(undefined), "unknown");
  assert.equal(clientIpKey("190.12.3.4"), "190.12.3.4");
  assert.equal(clientIpKey("::ffff:190.12.3.4"), "190.12.3.4");
  assert.equal(clientIpKey("2800:810:4a2:1:aaaa:bbbb:cccc:dddd"), "2800:810:4a2:1::/64");
  assert.equal(clientIpKey("2800:0810:04a2:0001::1"), "2800:810:4a2:1::/64");
  assert.equal(clientIpKey("2800:810::1"), "2800:810:0:0::/64");
  assert.equal(clientIpKey("::1"), "0:0:0:0::/64");
});

const fakeRes = () => {
  const r: any = { code: 0 };
  r.status = (c: number) => ((r.code = c), r);
  r.json = () => r;
  return r;
};

test("limitador: corta al pasar el máximo y reinicia al vencer la ventana", () => {
  let t = 0;
  const lim = createSimpleWindowRateLimiter({ windowMs: 1000, max: 2, key: (req) => String(req.ip), now: () => t });
  const hit = (ip: string) => {
    let passed = false;
    const res = fakeRes();
    lim({ ip } as any, res, () => (passed = true));
    return passed;
  };
  assert.equal(hit("a"), true);
  assert.equal(hit("a"), true);
  assert.equal(hit("a"), false);
  assert.equal(hit("b"), true);
  t = 1000;
  assert.equal(hit("a"), true);
});

test("limitador: la memoria queda acotada aunque roten las IPs", () => {
  let t = 0;
  const lim = createSimpleWindowRateLimiter({ windowMs: 60_000, max: 1, key: (req) => String(req.ip), maxKeys: 100, now: () => t });
  for (let i = 0; i < 10_000; i++) lim({ ip: `ip${i}` } as any, fakeRes(), () => {});
  // La más reciente sigue limitada (no se perdió su ventana).
  let passed = false;
  lim({ ip: "ip9999" } as any, fakeRes(), () => (passed = true));
  assert.equal(passed, false);
});

test("trust proxy loopback: toma la IP que pone nginx y no la que inventa el cliente", async () => {
  const app = express();
  app.set("trust proxy", "loopback");
  app.get("/ip", (req, res) => res.json({ ip: req.ip }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as any).port;
  try {
    // nginx reescribe X-Forwarded-For con $remote_addr (una sola IP).
    const viaNginx = await fetch(`http://127.0.0.1:${port}/ip`, { headers: { "X-Forwarded-For": "190.12.3.4" } });
    assert.equal((await viaNginx.json()).ip, "190.12.3.4");
    // Si un cliente manda su propio XFF y nginx lo agregara, gana el último salto (el real).
    const spoof = await fetch(`http://127.0.0.1:${port}/ip`, { headers: { "X-Forwarded-For": "1.1.1.1, 190.12.3.4" } });
    assert.equal((await spoof.json()).ip, "190.12.3.4");
  } finally {
    server.close();
  }
});
