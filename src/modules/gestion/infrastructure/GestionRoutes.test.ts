import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import type { IGestionService } from "../core/gestionService.js";
import { buildGestionRouter } from "./GestionRoutes.js";

/**
 * Rutas /gestion con el router real: el guard de roles decide antes que el servicio.
 * El "token" de prueba va en x-test-token: app:<id> | panel-<rol>:<id>.
 */
const fakeAuth = (req: Request, res: Response, next: NextFunction) => {
  const [kind, id] = String(req.header("x-test-token") ?? "").split(":");
  if (kind === "app") (req as any).auth = { id, isAdmin: false };
  // perms:<permiso>,<permiso> = cuenta del panel con esa lista de permisos (sin plantilla).
  else if (kind === "perms") (req as any).auth = { id: 7, isDashboardUser: true, role: "custom", permisos: id.split(",") };
  else if (kind?.startsWith("panel-")) {
    const role = kind.slice("panel-".length);
    (req as any).auth = { id, isAdmin: role === "admin" || role === "editor", isDashboardUser: true, role };
  } else return res.status(401).json({ status: 401 });
  next();
};

const start = async () => {
  const calls: string[] = [];
  const rec = (name: string) => async (...args: unknown[]) => {
    calls.push(name);
    return { ok: true, args };
  };
  const service: IGestionService = {
    listStaff: rec("listStaff") as any,
    getStaff: rec("getStaff") as any,
    createStaff: rec("createStaff") as any,
    updateStaff: rec("updateStaff") as any,
    deleteStaff: rec("deleteStaff") as any,
    listAreas: rec("listAreas") as any,
    getArea: rec("getArea") as any,
    createArea: rec("createArea") as any,
    updateArea: rec("updateArea") as any,
    deleteArea: rec("deleteArea") as any,
    vincularMiembro: rec("vincularMiembro") as any,
    buscarMiembros: rec("buscarMiembros") as any,
    staffDeUsuario: rec("staffDeUsuario") as any,
  };
  const app = express();
  app.use(express.json());
  app.use(buildGestionRouter(fakeAuth as any, service));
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

const ROUTES: Array<[string, string]> = [
  ["GET", "/gestion/staff"],
  ["GET", "/gestion/staff/1"],
  ["POST", "/gestion/staff"],
  ["PATCH", "/gestion/staff/1"],
  ["DELETE", "/gestion/staff/1"],
  ["GET", "/gestion/staff/buscar-miembros?q=ana"],
  ["PUT", "/gestion/staff/1/miembro"],
  ["PUT", "/gestion/usuarios/1/staff"],
  ["GET", "/gestion/areas"],
  ["GET", "/gestion/areas/1"],
  ["POST", "/gestion/areas"],
  ["PATCH", "/gestion/areas/1"],
  ["DELETE", "/gestion/areas/1"],
];

test("/gestion: Editor y usuarios de la app 403 sin llegar al servicio; sin token 401", async () => {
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

test("/gestion: Admin, GestionAdmin y Gestion pasan a todas las rutas (sin caché)", async () => {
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
  } finally {
    await s.close();
  }
});

test("/gestion/staff: el vínculo con la app solo con el permiso de staff; buscar y vincular, solo staff", async () => {
  const s = await start();
  try {
    // Lectores del listado desde otras páginas: sin el vínculo.
    for (const perm of ["gestion-areas", "gestion-merchandising"]) {
      const r = await s.call("GET", "/gestion/staff", `perms:${perm}`);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.result.args[1], { withMiembros: false });
      assert.equal((await s.call("GET", "/gestion/staff/buscar-miembros?q=ana", `perms:${perm}`)).status, 403);
      assert.equal((await s.call("PUT", "/gestion/staff/1/miembro", `perms:${perm}`, { usuarioId: 5 })).status, 403);
      assert.equal((await s.call("GET", "/gestion/staff/1", `perms:${perm}`)).status, 403);
    }
    const r = await s.call("GET", "/gestion/staff", "perms:gestion-staff");
    assert.deepEqual(r.body.result.args[1], { withMiembros: true });
    const d = await s.call("GET", "/gestion/staff/3", "perms:gestion-staff");
    assert.deepEqual(d.body.result.args, ["3", { withMiembros: true }]);
    const b = await s.call("GET", "/gestion/staff/buscar-miembros?q=ana", "perms:gestion-staff");
    assert.equal(b.status, 200);
    assert.deepEqual(s.calls.slice(-1), ["buscarMiembros"]);
    const v = await s.call("PUT", "/gestion/staff/4/miembro", "perms:gestion-staff", { usuarioId: 9 });
    assert.equal(v.status, 200);
    assert.deepEqual(v.body.result.args.slice(0, 2), ["4", { usuarioId: 9 }]);
    // El checkbox "Staff" de Usuarios: solo con el permiso de staff (no alcanza con "usuarios").
    for (const perm of ["usuarios", "gestion-areas", "gestion-merchandising"]) {
      assert.equal((await s.call("PUT", "/gestion/usuarios/7/staff", `perms:${perm}`, { esStaff: true })).status, 403);
    }
    const m = await s.call("PUT", "/gestion/usuarios/7/staff", "perms:gestion-staff", { esStaff: true });
    assert.equal(m.status, 200);
    assert.deepEqual(m.body.result.args.slice(0, 2), ["7", { esStaff: true }]);
    assert.equal((await s.call("PUT", "/gestion/usuarios/abc/staff", "perms:gestion-staff", { esStaff: true })).status, 403);
    // Variantes raras de la ruta no pasan la tabla de permisos.
    assert.equal((await s.call("PUT", "/gestion/staff/abc/miembro", "perms:gestion-staff", { usuarioId: 9 })).status, 403);
  } finally {
    await s.close();
  }
});
