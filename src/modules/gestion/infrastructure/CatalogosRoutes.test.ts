import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import type { ICatalogosService } from "../core/catalogosService.js";
import { buildCatalogosRouter } from "./CatalogosRoutes.js";

/**
 * Rutas de catálogos de gestión con el router real: el guard de roles decide antes que el servicio.
 * El "token" de prueba va en x-test-token: app:<id> | panel-<rol>:<id>.
 */
const fakeAuth = (req: Request, res: Response, next: NextFunction) => {
  const [kind, id] = String(req.header("x-test-token") ?? "").split(":");
  if (kind === "app") (req as any).auth = { id, isAdmin: false };
  else if (kind?.startsWith("panel-")) {
    const role = kind.slice("panel-".length);
    (req as any).auth = { id, isAdmin: role === "admin" || role === "editor", isDashboardUser: true, role };
  } else return res.status(401).json({ status: 401 });
  next();
};

const start = async () => {
  const calls: string[] = [];
  const rec = (name: string) => async (...args: unknown[]) => {
    calls.push(`${name}:${String(args[0])}`);
    return { ok: true };
  };
  const service: ICatalogosService = {
    list: rec("list") as any,
    get: rec("get") as any,
    create: rec("create") as any,
    update: rec("update") as any,
    remove: rec("remove") as any,
    suggestions: rec("suggestions") as any,
  };
  const app = express();
  app.use(express.json());
  app.use(buildCatalogosRouter(fakeAuth as any, service));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const r = await fetch(base + path, {
      method,
      headers: { "x-test-token": token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any, cache: r.headers.get("cache-control") };
  };
  return { call, calls, close: () => new Promise((r) => server.close(r)) };
};

const PATHS = ["institutos", "tipos-donacion", "proveedores", "speakers", "merchandising"];
const ROUTES: Array<[string, string]> = PATHS.flatMap((p): Array<[string, string]> => [
  ["GET", `/gestion/${p}`],
  ["GET", `/gestion/${p}/sugerencias`],
  ["GET", `/gestion/${p}/1`],
  ["POST", `/gestion/${p}`],
  ["PATCH", `/gestion/${p}/1`],
  ["DELETE", `/gestion/${p}/1`],
]);

test("catálogos de gestión: Editor y usuarios de la app 403 sin llegar al servicio; sin token 401", async () => {
  const s = await start();
  try {
    for (const [method, path] of ROUTES) {
      for (const tok of ["panel-editor:2", "app:1", "panel-inventado:9"]) {
        const r = await s.call(method, path, tok, method === "GET" || method === "DELETE" ? undefined : {});
        assert.equal(r.status, 403, `${tok} ${method} ${path}`);
      }
      assert.equal((await s.call(method, path, "nada")).status, 401);
    }
    assert.deepEqual(s.calls, []);
  } finally {
    await s.close();
  }
});

test("catálogos de gestión: Admin, GestionAdmin y Gestion pasan (sin caché) y cada ruta va a su catálogo", async () => {
  const s = await start();
  try {
    for (const tok of ["panel-admin:1", "panel-gestionadmin:3", "panel-gestion:4"]) {
      for (const [method, path] of ROUTES) {
        const r = await s.call(method, path, tok, method === "GET" || method === "DELETE" ? undefined : { nombre: "x" });
        assert.equal(r.status, method === "POST" ? 201 : 200, `${tok} ${method} ${path}`);
        assert.equal(r.cache, "private, no-store");
      }
    }
    assert.equal(s.calls.length, ROUTES.length * 3);
    // /sugerencias no cae en /:id, y tipos-donacion es el catálogo tiposDonacion.
    assert.ok(s.calls.includes("suggestions:tiposDonacion"));
    assert.ok(!s.calls.some((c) => c.startsWith("get:") && c.includes("sugerencias")));
    assert.ok(s.calls.includes("remove:merchandising"));
  } finally {
    await s.close();
  }
});
