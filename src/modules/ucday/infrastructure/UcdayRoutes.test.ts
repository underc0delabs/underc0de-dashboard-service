import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import { PNG } from "../../gestion/core/domain/archivos.fixtures.js";
import type { IUcdayService } from "../core/ucdayService.js";
import { buildUcdayRouter } from "./UcdayRoutes.js";
import { effectivePermissions } from "../../adminUsers/core/domain/permissions.js";

/** x-test-token: app:<id> | panel-<rol>:<id>[:ucday] (como el jwtValidator: auth.role y auth.permisos). */
const fakeAuth = (req: Request, res: Response, next: NextFunction) => {
  const [kind, id, extra] = String(req.header("x-test-token") ?? "").split(":");
  if (kind === "app") (req as any).auth = { id, isAdmin: false };
  else if (kind?.startsWith("panel-")) {
    const role = kind.slice("panel-".length);
    (req as any).auth = {
      id,
      isAdmin: true,
      isDashboardUser: true,
      role,
      ...(role === "admin"
        ? {}
        : {
            permisos: effectivePermissions({
              rol: ({ editor: "Editor", gestion: "Gestion", gestionadmin: "GestionAdmin", ucday: "UcDay" } as Record<string, string>)[role] ?? role,
              accesoUcday: extra === "ucday",
            }),
          }),
    };
  } else return res.status(401).json({ status: 401 });
  next();
};

const recording = () => {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const names = [
    "meta", "listEdiciones", "getEdicion", "createEdicion", "updateEdicion", "deleteEdicion", "dashboard", "opciones",
    "list", "get", "create", "update", "remove", "exportar", "sugerencias", "importar", "plantilla",
    "dolar", "guardarDolar", "refrescarDolar", "enlaceLogo", "servirArchivo",
    "comparativo", "candidatosCopia", "traer",
  ];
  const service = Object.fromEntries(
    names.map((n) => [n, async (...args: unknown[]) => (calls.push({ name: n, args }), n === "list" ? { rows: [], pagination: { total: 0 } } : { ok: true })]),
  ) as unknown as IUcdayService;
  return { service, calls };
};

const listen = async (service: IUcdayService) => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", buildUcdayRouter(fakeAuth as any, service, async () => [{ id: "e", titulo: "UD" }]));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  return { base, close: () => new Promise((r) => server.close(r)) };
};

const req = (base: string, path: string, token: string | null, init: RequestInit = {}) =>
  fetch(`${base}${path}`, { ...init, headers: { ...(token ? { "x-test-token": token } : {}), ...(init.headers as any) } });

test("acceso: Admin, UcDay y cuentas con accesoUcday; nadie más", async () => {
  const { service } = recording();
  const s = await listen(service);
  try {
    assert.equal((await req(s.base, "/ucday/ediciones", null)).status, 401);
    assert.equal((await req(s.base, "/ucday/ediciones", "app:1")).status, 403);
    for (const t of ["panel-editor:2", "panel-gestion:3", "panel-gestionadmin:4", "panel-viewer:5"]) {
      assert.equal((await req(s.base, "/ucday/ediciones", t)).status, 403, t);
    }
    for (const t of ["panel-admin:1", "panel-ucday:6", "panel-gestion:3:ucday", "panel-editor:2:ucday"]) {
      const r = await req(s.base, "/ucday/ediciones", t);
      assert.equal(r.status, 200, t);
      assert.equal(r.headers.get("cache-control"), "private, no-store");
    }
  } finally {
    await s.close();
  }
});

test("borrar una edición: solo Admin", async () => {
  const { service, calls } = recording();
  const s = await listen(service);
  try {
    assert.equal((await req(s.base, "/ucday/ediciones/1", "panel-ucday:6", { method: "DELETE" })).status, 403);
    assert.equal((await req(s.base, "/ucday/ediciones/1", "panel-gestion:3:ucday", { method: "DELETE" })).status, 403);
    assert.equal((await req(s.base, "/ucday/ediciones/1", "panel-admin:1", { method: "DELETE" })).status, 200);
    assert.deepEqual(calls.filter((c) => c.name === "deleteEdicion").map((c) => c.args), [["1"]]);
  } finally {
    await s.close();
  }
});

test("rutas: CRUD, export/import, logo antes que :id, dólar y eventos", async () => {
  const { service, calls } = recording();
  const s = await listen(service);
  const T = "panel-ucday:6";
  try {
    await req(s.base, "/ucday/ediciones/1/datos/empresas?q=acme&page=2", T);
    await req(s.base, "/ucday/ediciones/1/datos/empresas/exportar?filtrado=1", T);
    await req(s.base, "/ucday/ediciones/1/datos/empresas/sugerencias?campo=responsable", T);
    await req(s.base, "/ucday/ediciones/1/datos/empresas/7/logo/enlace", T);
    await req(s.base, "/ucday/ediciones/1/datos/staff/9", T);
    await req(s.base, "/ucday/ediciones/1/datos/staff/9", T, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ nombre: "A" }) });
    await req(s.base, "/ucday/ediciones/1/datos/asistentes/importar", T, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ filas: [["a"]] }) });
    await req(s.base, "/ucday/plantillas/asistentes", T);
    await req(s.base, "/ucday/dolar/refrescar", T, { method: "POST" });
    const ev = await (await req(s.base, "/ucday/eventos", T)).json();
    assert.equal(ev.result[0].titulo, "UD");
    assert.deepEqual(
      calls.map((c) => c.name),
      ["list", "exportar", "sugerencias", "enlaceLogo", "get", "update", "importar", "plantilla", "refrescarDolar"],
    );
    assert.deepEqual(calls[3].args, ["1", "7"]);
    assert.deepEqual(calls[5].args.slice(0, 4), ["1", "staff", "9", { nombre: "A" }]);
  } finally {
    await s.close();
  }
});

test("logo multipart: pasa el archivo; otro campo de archivo o más de 3 MB se rechaza", async () => {
  const { service, calls } = recording();
  const s = await listen(service);
  const T = "panel-admin:1";
  try {
    const fd = new FormData();
    fd.append("nombre", "Acme");
    fd.append("logo", new Blob([PNG], { type: "image/png" }), "logo.png");
    assert.equal((await req(s.base, "/ucday/ediciones/1/datos/empresas", T, { method: "POST", body: fd })).status, 201);
    const c = calls.find((x) => x.name === "create")!;
    assert.equal((c.args[2] as any).nombre, "Acme");
    assert.equal((c.args[3] as any).logo.originalname, "logo.png");
    const otro = new FormData();
    otro.append("adjunto", new Blob([PNG]), "x.png");
    assert.equal((await req(s.base, "/ucday/ediciones/1/datos/empresas", T, { method: "POST", body: otro })).status, 400);
    const grande = new FormData();
    grande.append("logo", new Blob([Buffer.alloc(3 * 1024 * 1024 + 1)]), "x.png");
    const r = await req(s.base, "/ucday/ediciones/1/datos/empresas", T, { method: "POST", body: grande });
    assert.equal(r.status, 400);
    assert.match((await r.json()).msg, /3 MB/);
  } finally {
    await s.close();
  }
});

test("archivos firmados: sin token, la firma la valida el servicio", async () => {
  const { service, calls } = recording();
  (service as any).servirArchivo = async (...args: unknown[]) => {
    calls.push({ name: "servirArchivo", args });
    const e: any = new Error("El enlace venció");
    e.status = 403;
    throw e;
  };
  const s = await listen(service);
  try {
    const r = await req(s.base, "/ucday/archivos/logo/7/123/abc", null);
    assert.equal(r.status, 403);
    assert.deepEqual(calls[0].args, ["logo", "7", "123", "abc"]);
  } finally {
    await s.close();
  }
});

test("multi-edición: comparativo y traer de otra edición con el mismo guard", async () => {
  const { service, calls } = recording();
  const s = await listen(service);
  try {
    for (const [m, p] of [["GET", "/ucday/comparativo"], ["GET", "/ucday/ediciones/2/traer/empresas?desde=1"], ["POST", "/ucday/ediciones/2/traer/staff"]] as const) {
      const init = m === "POST" ? { method: m, body: JSON.stringify({ desde: 1, todos: true }), headers: { "content-type": "application/json" } } : { method: m };
      assert.equal((await req(s.base, p, null, init)).status, 401);
      assert.equal((await req(s.base, p, "app:1", init)).status, 403);
      assert.equal((await req(s.base, p, "panel-editor:2", init)).status, 403);
      assert.equal((await req(s.base, p, "panel-gestion:3", init)).status, 403);
      assert.equal((await req(s.base, p, "panel-ucday:6", init)).status, 200);
    }
    const t = calls.find((c) => c.name === "traer")!;
    assert.deepEqual(t.args, ["2", "staff", { desde: 1, todos: true }]);
    assert.deepEqual(calls.find((c) => c.name === "candidatosCopia")!.args.slice(0, 2), ["2", "empresas"]);
  } finally {
    await s.close();
  }
});
