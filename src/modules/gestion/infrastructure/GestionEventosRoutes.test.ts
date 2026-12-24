import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import type { IGestionEventosService } from "../core/eventosService.js";
import { buildGestionEventosRouter } from "./GestionEventosRoutes.js";

/** Mismo "token" de prueba que GestionRoutes.test.ts: x-test-token app:<id> | panel-<rol>:<id>. */
const fakeAuth = (req: Request, res: Response, next: NextFunction) => {
  const [kind, id] = String(req.header("x-test-token") ?? "").split(":");
  if (kind === "app") (req as any).auth = { id, isAdmin: false };
  else if (kind?.startsWith("panel-")) {
    const role = kind.slice("panel-".length);
    (req as any).auth = { id, isAdmin: role === "admin" || role === "editor", isDashboardUser: true, role };
  } else return res.status(401).json({ status: 401 });
  next();
};

const recording = () => {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const rec = (name: string) => async (...args: unknown[]) => {
    calls.push({ name, args });
    return { ok: true };
  };
  const names = ["list", "get", "create", "update", "remove", "opciones", "calendario", "dashboard"];
  return { service: Object.fromEntries(names.map((n) => [n, rec(n)])) as unknown as IGestionEventosService, calls };
};

const listen = async (service: IGestionEventosService) => {
  const app = express();
  app.use(express.json());
  app.use(buildGestionEventosRouter(fakeAuth as any, service));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
};

const ID = "11111111-1111-4111-8111-111111111111";
const ROUTES: Array<[string, string]> = [
  ["GET", "/gestion/eventos"],
  ["GET", "/gestion/eventos/opciones"],
  ["GET", `/gestion/eventos/${ID}`],
  ["POST", "/gestion/eventos"],
  ["PATCH", `/gestion/eventos/${ID}`],
  ["DELETE", `/gestion/eventos/${ID}`],
  ["GET", "/gestion/calendario"],
  ["GET", "/gestion/dashboard"],
];

test("/gestion/eventos, calendario y dashboard: Editor y app 403; sin token 401; roles de gestión 200", async () => {
  const { service, calls } = recording();
  const s = await listen(service);
  try {
    for (const [method, p] of ROUTES) {
      for (const tok of ["panel-editor:2", "app:1", "panel-inventado:9"]) {
        const r = await fetch(s.base + p, { method, headers: { "x-test-token": tok } });
        assert.equal(r.status, 403, `${tok} ${method} ${p}`);
      }
      assert.equal((await fetch(s.base + p, { method })).status, 401, `${method} ${p}`);
    }
    assert.deepEqual(calls, []);
    for (const role of ["admin", "gestionadmin", "gestion"]) {
      for (const [method, p] of ROUTES) {
        const r = await fetch(s.base + p, { method, headers: { "x-test-token": `panel-${role}:1` } });
        assert.ok(r.status === 200 || r.status === 201, `${role} ${method} ${p}`);
        assert.equal(r.headers.get("cache-control"), "private, no-store");
      }
    }
  } finally {
    await s.close();
  }
});

test("el servicio recibe el rol del token (no del body) y /opciones no cae en /:id", async () => {
  const { service, calls } = recording();
  const s = await listen(service);
  try {
    await fetch(`${s.base}/gestion/eventos`, {
      method: "POST",
      headers: { "x-test-token": "panel-gestion:1", "content-type": "application/json" },
      body: JSON.stringify({ title: "X", role: "admin" }),
    });
    assert.equal(calls[0].name, "create");
    assert.equal(calls[0].args[1], "gestion");
    await fetch(`${s.base}/gestion/eventos/opciones`, { headers: { "x-test-token": "panel-gestion:1" } });
    assert.equal(calls[1].name, "opciones");
    await fetch(`${s.base}/gestion/calendario?mes=2027-01`, { headers: { "x-test-token": "panel-gestion:1" } });
    assert.equal((calls[2].args[0] as any).mes, "2027-01");
  } finally {
    await s.close();
  }
});

test("multipart (Admin): la foto llega al servicio; si no es imagen por contenido, 400", async () => {
  const { service, calls } = recording();
  const s = await listen(service);
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const fd = new FormData();
    fd.append("title", "X");
    fd.append("staffIds", "1,2");
    fd.append("image", new Blob([png], { type: "image/png" }), "../../evil.html");
    const r = await fetch(`${s.base}/gestion/eventos/${ID}`, { method: "PATCH", headers: { "x-test-token": "panel-admin:1" }, body: fd });
    assert.equal(r.status, 200);
    const [id, body, role, img] = calls[0].args as any[];
    assert.equal(id, ID);
    assert.equal(body.staffIds, "1,2");
    assert.equal(role, "admin");
    assert.equal(img.originalname, "evento.png");

    const bad = new FormData();
    bad.append("image", new Blob(["<svg onload=alert(1)>"], { type: "image/png" }), "x.png");
    const r2 = await fetch(`${s.base}/gestion/eventos/${ID}`, { method: "PATCH", headers: { "x-test-token": "panel-admin:1" }, body: bad });
    assert.equal(r2.status, 400);
    assert.equal(calls.length, 1);
  } finally {
    await s.close();
  }
});
