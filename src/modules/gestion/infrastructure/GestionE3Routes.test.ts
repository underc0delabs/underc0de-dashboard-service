import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import { PDF, PNG, SVG } from "../core/domain/archivos.fixtures.js";
import { GestionE3Service, type IGestionE3Repository, type IGestionE3Service } from "../core/e3Service.js";
import { GestionArchivosDisco } from "./gestionArchivos.js";
import { buildGestionE3Router } from "./GestionE3Routes.js";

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

const listen = async (service: IGestionE3Service) => {
  const app = express();
  app.use(express.json());
  app.use(buildGestionE3Router(fakeAuth as any, service));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
};

const recordingService = () => {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const rec = (name: string) => async (...args: unknown[]) => {
    calls.push({ name, args });
    return { ok: true };
  };
  const names = [
    "listEmpresas", "getEmpresa", "createEmpresa", "updateEmpresa", "deleteEmpresa",
    "listPasantes", "getPasante", "createPasante", "updatePasante", "deletePasante",
    "listPasantias", "getPasantia", "createPasantia", "updatePasantia", "deletePasantia",
    "listPublicaciones", "getPublicacion", "createPublicacion", "updatePublicacion", "deletePublicacion",
    "opciones", "enlace", "servir",
  ];
  const service = Object.fromEntries(names.map((n) => [n, rec(n)])) as unknown as IGestionE3Service;
  return { service, calls };
};

const ROUTES: Array<[string, string]> = [];
for (const m of ["empresas", "pasantes", "pasantias", "publicaciones"]) {
  ROUTES.push(["GET", `/gestion/${m}`], ["GET", `/gestion/${m}/1`], ["POST", `/gestion/${m}`], ["PATCH", `/gestion/${m}/1`], ["DELETE", `/gestion/${m}/1`]);
}
ROUTES.push(["GET", "/gestion/opciones"], ["GET", "/gestion/archivos/cv/1/enlace"]);

test("/gestion (empresas, pasantes, pasantías, publicaciones, adjuntos): Editor y app 403; sin token 401", async () => {
  const { service, calls } = recordingService();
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
      const r = await fetch(`${s.base}/gestion/empresas`, { headers: { "x-test-token": `panel-${role}:1` } });
      assert.equal(r.status, 200, role);
      assert.equal(r.headers.get("cache-control"), "private, no-store");
    }
  } finally {
    await s.close();
  }
});

test("multipart: el servicio recibe los campos de texto y los archivos del módulo", async () => {
  const { service, calls } = recordingService();
  const s = await listen(service);
  try {
    const fd = new FormData();
    fd.append("nombre", "ACME");
    fd.append("contactada", "true");
    fd.append("logo", new Blob([PNG], { type: "image/png" }), "logo.png");
    fd.append("contrato", new Blob([PDF], { type: "application/pdf" }), "contrato firmado.pdf");
    const r = await fetch(`${s.base}/gestion/empresas`, { method: "POST", body: fd, headers: { "x-test-token": "panel-gestion:1" } });
    assert.equal(r.status, 201);
    const [body, files] = calls[0].args as [any, any];
    assert.equal(body.nombre, "ACME");
    assert.equal(files.logo.originalname, "logo.png");
    assert.ok(Buffer.from(files.contrato.buffer).equals(PDF));

    // Campo de archivo de otro módulo → 400 sin llegar al servicio.
    const bad = new FormData();
    bad.append("cv", new Blob([PDF]), "cv.pdf");
    const r2 = await fetch(`${s.base}/gestion/empresas`, { method: "POST", body: bad, headers: { "x-test-token": "panel-gestion:1" } });
    assert.equal(r2.status, 400);
    assert.equal(((await r2.json()) as any).code, "UC-GAR-005");

    // Más de 5 MB → 400 con el mensaje del sistema viejo.
    const big = new FormData();
    big.append("cv", new Blob([Buffer.alloc(5 * 1024 * 1024 + 10)]), "cv.pdf");
    const r3 = await fetch(`${s.base}/gestion/pasantes/1`, { method: "PATCH", body: big, headers: { "x-test-token": "panel-gestion:1" } });
    const j3: any = await r3.json();
    assert.equal(r3.status, 400);
    assert.equal(j3.code, "UC-GAR-002");
    assert.match(j3.msg, /El CV supera el tamaño máximo de 5 MB/);
    assert.equal(calls.length, 1);

    // Pasantías no aceptan archivos (multipart sin multer → el body no se interpreta).
    const r4 = await fetch(`${s.base}/gestion/pasantias`, {
      method: "POST",
      body: JSON.stringify({ pasanteId: 1 }),
      headers: { "x-test-token": "panel-gestion:1", "content-type": "application/json" },
    });
    assert.equal(r4.status, 201);
  } finally {
    await s.close();
  }
});

test("servir: con enlace firmado y sin token; cabeceras de seguridad; contenido exacto", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gestion-e3-"));
  const disco = GestionArchivosDisco(dir);
  await disco.guardar("logo", "logo_55555555555555555555.svg", SVG);
  await disco.guardar("cv", "cv_22222222222222222222.pdf", PDF);
  const repo = {
    archivoDe: async (tipo: string) =>
      tipo === "logo"
        ? { archivo: "logo_55555555555555555555.svg", nombre: "marca.svg" }
        : tipo === "cv"
          ? { archivo: "cv_22222222222222222222.pdf", nombre: "Currículum.pdf" }
          : null,
  } as unknown as IGestionE3Repository;
  const service = GestionE3Service(repo, disco, { secret: "k" });
  const s = await listen(service);
  try {
    const e = await fetch(`${s.base}/gestion/archivos/logo/5/enlace`, { headers: { "x-test-token": "panel-gestion:1" } });
    const { result } = (await e.json()) as any;
    const r = await fetch(s.base + result.url);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/svg+xml");
    assert.match(r.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.match(r.headers.get("content-disposition") ?? "", /^inline;/);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(SVG));

    const cv = (await service.enlace("cv", 3)).url;
    const r2 = await fetch(s.base + cv);
    assert.equal(r2.status, 200);
    assert.match(r2.headers.get("content-disposition") ?? "", /^attachment; filename="Curriculum.pdf"; filename\*=UTF-8''Curr%C3%ADculum.pdf$/);
    assert.ok(Buffer.from(await r2.arrayBuffer()).equals(PDF));

    const r3 = await fetch(s.base + cv.replace(/\/[^/]+$/, "/" + "A".repeat(43)));
    assert.equal(r3.status, 403);
    assert.equal(((await r3.json()) as any).code, "UC-GAR-403");
    assert.equal((await fetch(`${s.base}/gestion/archivos/cv/3/1/x`)).status, 403);
    assert.equal((await fetch(`${s.base}/gestion/archivos/flyer/3/1/x`)).status, 403);
  } finally {
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
