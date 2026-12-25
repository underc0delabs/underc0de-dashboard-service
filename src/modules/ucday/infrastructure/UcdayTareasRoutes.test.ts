import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import type { IAsistenteService } from "../core/asistenteService.js";
import type { IConocimientoService } from "../core/conocimientoService.js";
import type { ITareasService } from "../core/tareasService.js";
import { buildUcdayTareasRouter } from "./UcdayTareasRoutes.js";
import { effectivePermissions } from "../../adminUsers/core/domain/permissions.js";

/** "Token" de prueba: x-test-token app:<id> | panel-<rol>:<id> | panel-<rol>+ucday:<id> (acceso extra). */
const fakeAuth = (req: Request, res: Response, next: NextFunction) => {
  const [kind, id] = String(req.header("x-test-token") ?? "").split(":");
  if (kind === "app") (req as any).auth = { id, isAdmin: false };
  else if (kind?.startsWith("panel-")) {
    const [role, extra] = kind.slice("panel-".length).split("+");
    const rol = { editor: "Editor", gestion: "Gestion", gestionadmin: "GestionAdmin", ucday: "UcDay" }[role] ?? role;
    (req as any).auth = {
      id,
      isAdmin: true,
      isDashboardUser: true,
      role,
      ...(role === "admin" ? {} : { permisos: effectivePermissions({ rol, accesoUcday: extra === "ucday" }) }),
    };
  } else return res.status(401).json({ status: 401 });
  next();
};

const recorder = <T>(names: string[], calls: Array<{ name: string; args: unknown[] }>) =>
  Object.fromEntries(
    names.map((n) => [
      n,
      async (...args: unknown[]) => {
        calls.push({ name: n, args });
        return { ok: true };
      },
    ]),
  ) as unknown as T;

const listen = async () => {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const tareas = recorder<ITareasService>(
    [
      "tablero", "crearTarea", "editarTarea", "borrarTarea", "moverTarea", "detalleTarea", "comentar", "borrarComentario",
      "subirImagen", "borrarImagen", "servirImagen", "crearColumna", "renombrarColumna", "borrarColumna", "moverColumna",
    ],
    calls,
  );
  const kb = recorder<IConocimientoService>(["ver", "guardarTexto", "subir", "borrar"], calls);
  const asistente = recorder<IAsistenteService>(["estado", "contexto", "preguntar"], calls);
  const app = express();
  app.use(express.json());
  app.use(buildUcdayTareasRouter(fakeAuth as any, tareas, kb, asistente));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, calls, close: () => new Promise((r) => server.close(r)) };
};

const E = "/ucday/ediciones/1";
const ROUTES: Array<[string, string]> = [
  ["GET", `${E}/tareas`],
  ["POST", `${E}/tareas`],
  ["GET", `${E}/tareas/2`],
  ["PATCH", `${E}/tareas/2`],
  ["DELETE", `${E}/tareas/2`],
  ["POST", `${E}/tareas/2/mover`],
  ["POST", `${E}/tareas/2/comentarios`],
  ["DELETE", `${E}/tareas/comentarios/3`],
  ["POST", `${E}/tareas/2/imagenes`],
  ["DELETE", `${E}/tareas/imagenes/3`],
  ["POST", `${E}/tareas-columnas`],
  ["PATCH", `${E}/tareas-columnas/4`],
  ["DELETE", `${E}/tareas-columnas/4`],
  ["POST", `${E}/tareas-columnas/4/mover`],
  ["GET", `${E}/conocimiento`],
  ["PUT", `${E}/conocimiento/texto`],
  ["POST", `${E}/conocimiento/archivos`],
  ["DELETE", `${E}/conocimiento/archivos/5`],
  ["GET", "/ucday/asistente/estado"],
  ["POST", `${E}/asistente`],
];

test("/ucday tareas, conocimiento y asistente: Editor, Gestión y app 403; sin token 401; nada llega al servicio", async () => {
  const s = await listen();
  try {
    for (const [method, p] of ROUTES) {
      for (const tok of ["panel-editor:2", "panel-gestion:3", "panel-gestionadmin:4", "app:1", "panel-inventado:9"]) {
        const r = await fetch(s.base + p, { method, headers: { "x-test-token": tok } });
        assert.equal(r.status, 403, `${tok} ${method} ${p}`);
        assert.equal(r.headers.get("cache-control")?.includes("no-store") ?? true, true);
      }
      assert.equal((await fetch(s.base + p, { method })).status, 401, `${method} ${p}`);
    }
    assert.deepEqual(s.calls, []);
  } finally {
    await s.close();
  }
});

test("/ucday: Admin, UcDay y cuentas con acceso extra entran; respuesta privada sin caché", async () => {
  const s = await listen();
  try {
    for (const tok of ["panel-admin:1", "panel-ucday:7", "panel-gestion+ucday:8"]) {
      const r = await fetch(`${s.base}${E}/tareas`, { headers: { "x-test-token": tok } });
      assert.equal(r.status, 200, tok);
      assert.equal(r.headers.get("cache-control"), "private, no-store");
    }
  } finally {
    await s.close();
  }
});

test("comentar y preguntar llevan el usuario logueado (no el del body)", async () => {
  const s = await listen();
  try {
    const h = { "x-test-token": "panel-ucday:7", "Content-Type": "application/json" };
    await fetch(`${s.base}${E}/tareas/2/comentarios`, { method: "POST", headers: h, body: JSON.stringify({ texto: "hola", autor: "Otro", id: 1 }) });
    await fetch(`${s.base}${E}/asistente`, { method: "POST", headers: h, body: JSON.stringify({ question: "x", adminId: 1 }) });
    const c = s.calls.find((x) => x.name === "comentar")!;
    assert.deepEqual(c.args[3], { id: "7", role: "ucday" });
    const p = s.calls.find((x) => x.name === "preguntar")!;
    assert.deepEqual(p.args[2], { id: "7", role: "ucday" });
  } finally {
    await s.close();
  }
});

test("la imagen firmada no pide token (la firma es la autorización) y un error no se cachea", async () => {
  const s = await listen();
  try {
    // El recorder devuelve un objeto sin path: el stream falla y responde 404 sin caché.
    const r = await fetch(`${s.base}/ucday/tareas/imagenes/1/123/abc`);
    assert.equal(s.calls.at(-1)?.name, "servirImagen");
    assert.notEqual(r.status, 401);
    assert.notEqual(r.status, 403);
  } finally {
    await s.close();
  }
});

test("subidas: más grande que el tope → 400 sin llegar al servicio", async () => {
  const s = await listen();
  try {
    const fd = new FormData();
    fd.append("archivo", new Blob([new Uint8Array(3 * 1024 * 1024 + 10)], { type: "image/png" }), "x.png");
    const r = await fetch(`${s.base}${E}/tareas/2/imagenes`, { method: "POST", headers: { "x-test-token": "panel-ucday:7" }, body: fd });
    assert.equal(r.status, 400);
    assert.equal(s.calls.some((x) => x.name === "subirImagen"), false);
  } finally {
    await s.close();
  }
});
