import assert from "node:assert/strict";
import test from "node:test";
import { PDF, PNG, SVG } from "./domain/archivos.fixtures.js";
import { GestionE3Service, type IGestionArchivos, type IGestionE3Repository } from "./e3Service.js";
import { GestionForeignKeyError } from "./gestionService.js";

const NOW = new Date("2026-12-24T15:00:01Z");
const SECRET = "test-secret";

/** Disco en memoria: registra altas y bajas. */
const fakeDisco = () => {
  const files = new Map<string, Buffer>();
  const log: string[] = [];
  let failNext = false;
  const disco: IGestionArchivos = {
    async guardar(tipo, archivo, buf) {
      if (failNext) {
        failNext = false;
        throw new Error("disco lleno");
      }
      files.set(`${tipo}/${archivo}`, buf);
      log.push(`+${tipo}/${archivo}`);
    },
    async borrar(tipo, archivo) {
      if (!archivo) return;
      files.delete(`${tipo}/${archivo}`);
      log.push(`-${tipo}/${archivo}`);
    },
    async ubicar(tipo, archivo) {
      const b = files.get(`${tipo}/${archivo}`);
      return b ? { path: `/x/${tipo}/${archivo}`, size: b.length } : null;
    },
  };
  return { disco, files, log, failNext: () => (failNext = true) };
};

const empresaRow = (over: Record<string, unknown> = {}) => ({
  id: 5,
  nombre: "ACME",
  encargado: "Ana",
  telefono: "1",
  web: null,
  instagram: null,
  contactada: false,
  realizaDonacion: false,
  tipoDonacionId: null,
  tipoDonacion: null,
  tipoAcuerdo: null,
  logoArchivo: "logo_00000000000000000000.png",
  logoNombre: "viejo.png",
  contratoArchivo: null,
  contratoNombre: null,
  ...over,
});

const fakeRepo = (over: Partial<IGestionE3Repository> = {}) => {
  const calls: Array<[string, unknown[]]> = [];
  const rec = <T>(name: string, value: T) => async (...args: unknown[]) => {
    calls.push([name, args]);
    return value;
  };
  const repo: IGestionE3Repository = {
    listEmpresas: rec("listEmpresas", [empresaRow()]) as any,
    getEmpresa: rec("getEmpresa", empresaRow()) as any,
    createEmpresa: rec("createEmpresa", 5) as any,
    updateEmpresa: rec("updateEmpresa", { logo: "logo_00000000000000000000.png" }) as any,
    deleteEmpresa: rec("deleteEmpresa", { logo: "logo_00000000000000000000.png", contrato: "contrato_11111111111111111111.pdf" }) as any,
    listPasantes: rec("listPasantes", []) as any,
    getPasante: rec("getPasante", { id: 3, cvArchivo: "cv_22222222222222222222.pdf", cvNombre: "CV.pdf" }) as any,
    createPasante: rec("createPasante", 3) as any,
    updatePasante: rec("updatePasante", { cv: "cv_22222222222222222222.pdf" }) as any,
    deletePasante: rec("deletePasante", { cv: null }) as any,
    listPasantias: rec("listPasantias", [{ id: 1, fechaInicio: "2026-12-25", fechaFin: null }]) as any,
    getPasantia: rec("getPasantia", { id: 1, fechaInicio: "2026-01-01", fechaFin: "2026-02-01" }) as any,
    savePasantia: rec("savePasantia", 1) as any,
    deletePasantia: rec("deletePasantia", true) as any,
    listPublicaciones: rec("listPublicaciones", [
      { id: 2, flyerArchivo: "flyer_33333333333333333333.pdf", flyerNombre: "f.pdf", medios: ["x"] },
      { id: 4, flyerArchivo: "flyer_44444444444444444444.png", flyerNombre: "f.png", medios: ["x"] },
    ]) as any,
    getPublicacion: rec("getPublicacion", { id: 2, flyerArchivo: null, flyerNombre: null, medios: ["x"] }) as any,
    createPublicacion: rec("createPublicacion", 2) as any,
    updatePublicacion: rec("updatePublicacion", { flyer: null }) as any,
    deletePublicacion: rec("deletePublicacion", { flyer: "flyer_33333333333333333333.pdf" }) as any,
    tipoDonacionExists: rec("tipoDonacionExists", true) as any,
    institutoExists: rec("institutoExists", true) as any,
    pasanteExists: rec("pasanteExists", true) as any,
    empresaExists: rec("empresaExists", true) as any,
    opciones: rec("opciones", { tiposDonacion: [], institutos: [], pasantes: [], empresas: [] }) as any,
    archivoDe: rec("archivoDe", { archivo: "cv_22222222222222222222.pdf", nombre: "Mi CV.pdf" }) as any,
    ...over,
  };
  return { repo, calls };
};

const EMPRESA = { nombre: "ACME", encargado: "Ana", telefono: "1" };
const file = (originalname: string, buffer: Buffer) => ({ originalname, buffer, size: buffer.length });

test("empresa: valida texto antes que archivos; nunca expone el nombre en disco", async () => {
  const d = fakeDisco();
  const { repo, calls } = fakeRepo();
  const s = GestionE3Service(repo, d.disco, { secret: SECRET, now: () => NOW });
  await assert.rejects(s.createEmpresa({}, { logo: file("l.png", PNG) }), { code: "UC-GEM-001" });
  assert.equal(d.files.size, 0, "con datos inválidos no se guarda ningún archivo");
  const out: any = await s.createEmpresa(EMPRESA, { logo: file("l.png", PNG), contrato: file("c.pdf", PDF) });
  assert.equal(d.files.size, 2);
  const [, [, refs]] = calls.find(([n]) => n === "createEmpresa") as any;
  assert.match(refs.logo.archivo, /^logo_[0-9a-f]{20}\.png$/);
  assert.equal(refs.contrato.nombre, "c.pdf");
  assert.equal(out.logoArchivo, undefined);
  assert.equal(out.logo.nombre, "viejo.png");
  assert.match(out.logo.url, /^\/gestion\/archivos\/logo\/5\/\d+\/[A-Za-z0-9_-]{43}$/);
  assert.equal(out.contrato, null);
});

test("empresa: si un archivo falla no queda ninguno; si falla la base se borran los nuevos", async () => {
  const d = fakeDisco();
  const { repo } = fakeRepo({
    createEmpresa: async () => {
      throw new Error("db caída");
    },
  });
  const s = GestionE3Service(repo, d.disco, { secret: SECRET, now: () => NOW });
  await assert.rejects(s.createEmpresa(EMPRESA, { logo: file("l.png", PNG), contrato: file("c.pdf", PNG) }), {
    code: "UC-GAR-004",
  });
  assert.equal(d.files.size, 0);
  await assert.rejects(s.createEmpresa(EMPRESA, { logo: file("l.png", PNG) }), /db caída/);
  assert.equal(d.files.size, 0, "el logo nuevo se borró");
  d.failNext();
  await assert.rejects(s.createEmpresa(EMPRESA, { logo: file("l.png", PNG) }), { code: "UC-GAR-500" });
  await assert.rejects(s.createEmpresa(EMPRESA, { cv: file("c.pdf", PDF) }), { code: "UC-GAR-005" });
});

test("empresa: al reemplazar, el anterior se borra recién después de guardar; tipo de donación inexistente", async () => {
  const d = fakeDisco();
  const { repo } = fakeRepo();
  const s = GestionE3Service(repo, d.disco, { secret: SECRET, now: () => NOW });
  await s.updateEmpresa("5", EMPRESA, { logo: file("n.svg", SVG) });
  assert.match(d.log[0], /^\+logo\/logo_[0-9a-f]{20}\.svg$/);
  assert.equal(d.log[1], "-logo/logo_00000000000000000000.png");

  const { repo: r2 } = fakeRepo({ updateEmpresa: async () => null });
  const d2 = fakeDisco();
  await assert.rejects(GestionE3Service(r2, d2.disco, { secret: SECRET }).updateEmpresa(9, EMPRESA, { logo: file("n.png", PNG) }), {
    code: "UC-GEM-404",
  });
  assert.equal(d2.files.size, 0, "registro inexistente: se descarta el archivo nuevo");

  const { repo: r3 } = fakeRepo({ tipoDonacionExists: async () => false });
  await assert.rejects(
    GestionE3Service(r3, d.disco, { secret: SECRET }).createEmpresa({ ...EMPRESA, realizaDonacion: true, tipoDonacionId: 99 }, {}),
    { code: "UC-GEM-002" },
  );
  await assert.rejects(s.updateEmpresa("abc", EMPRESA, {}), { code: "UC-GEM-404" });
});

test("borrar: archivos del registro; con pasantías 409 (empresa y pasante)", async () => {
  const d = fakeDisco();
  const { repo } = fakeRepo();
  const s = GestionE3Service(repo, d.disco, { secret: SECRET });
  assert.deepEqual(await s.deleteEmpresa("5"), { id: 5 });
  assert.deepEqual(d.log, ["-logo/logo_00000000000000000000.png", "-contrato/contrato_11111111111111111111.pdf"]);
  const fk = async () => {
    throw new GestionForeignKeyError();
  };
  const { repo: r2 } = fakeRepo({ deleteEmpresa: fk, deletePasante: fk, deletePublicacion: async () => null });
  const s2 = GestionE3Service(r2, d.disco, { secret: SECRET });
  await assert.rejects(s2.deleteEmpresa(5), { code: "UC-GEM-409", status: 409, message: /pasantías asociadas/ });
  await assert.rejects(s2.deletePasante(5), { code: "UC-GPS-409", status: 409 });
  await assert.rejects(s2.deletePublicacion(5), { code: "UC-GPB-404" });
});

test("pasantes: CV reemplazado; institución inexistente", async () => {
  const d = fakeDisco();
  const { repo } = fakeRepo();
  const s = GestionE3Service(repo, d.disco, { secret: SECRET });
  const out: any = await s.updatePasante(3, { nombreApellido: "A", telefono: "1" }, { cv: file("Mi CV.pdf", PDF) });
  assert.equal(d.log.at(-1), "-cv/cv_22222222222222222222.pdf");
  assert.equal(out.cv.nombre, "CV.pdf");
  assert.equal(out.cv.url, undefined, "el CV no lleva enlace en el listado: se pide al descargar");
  const { repo: r2 } = fakeRepo({ institutoExists: async () => false });
  await assert.rejects(GestionE3Service(r2, d.disco, { secret: SECRET }).createPasante({ nombreApellido: "A", telefono: "1", institutoId: 8 }, {}), {
    code: "UC-GPS-002",
  });
});

test("pasantías: estado calculado y referencias", async () => {
  const { repo, calls } = fakeRepo();
  const s = GestionE3Service(repo, fakeDisco().disco, { secret: SECRET, now: () => NOW });
  const list: any[] = await s.listPasantias({ estado: "programada" });
  assert.equal(list[0].estado, "programada");
  assert.equal(calls.find(([n]) => n === "listPasantias")?.[1][1], "2026-12-24", "hoy en Argentina");
  assert.equal(((await s.getPasantia(1)) as any).estado, "finalizada");
  const { repo: r2 } = fakeRepo({ empresaExists: async () => false });
  await assert.rejects(
    GestionE3Service(r2, fakeDisco().disco, { secret: SECRET }).createPasantia({ pasanteId: 1, empresaId: 2, fechaInicio: "2026-01-01" }),
    { code: "UC-GPN-002" },
  );
});

test("publicaciones: flyer imagen con enlace, PDF sin enlace en el listado", async () => {
  const { repo } = fakeRepo();
  const s = GestionE3Service(repo, fakeDisco().disco, { secret: SECRET, now: () => NOW });
  const [pdf, png]: any[] = await s.listPublicaciones({});
  assert.equal(pdf.flyer.tipo, "pdf");
  assert.equal(pdf.flyer.url, undefined);
  assert.match(png.flyer.url, /^\/gestion\/archivos\/flyer\/4\//);
});

test("enlace + servir: firma válida, cabeceras seguras; vencido, alterado o reemplazado → 403", async () => {
  const d = fakeDisco();
  await d.disco.guardar("cv", "cv_22222222222222222222.pdf", PDF);
  let archivo = "cv_22222222222222222222.pdf";
  const { repo } = fakeRepo({ archivoDe: async () => ({ archivo, nombre: "Mi CV.pdf" }) });
  let now = NOW;
  const s = GestionE3Service(repo, d.disco, { secret: SECRET, now: () => now });
  const e = await s.enlace("cv", "3");
  assert.equal(e.nombre, "Mi CV.pdf");
  const [, , , tipo, id, exp, sig] = e.url.split("/");
  const f = await s.servir(tipo, id, exp, sig);
  assert.equal(f.headers["Content-Type"], "application/pdf");
  assert.equal(f.headers["X-Content-Type-Options"], "nosniff");
  assert.match(f.headers["Content-Security-Policy"], /sandbox/);
  assert.match(f.headers["Content-Disposition"], /^attachment; filename="Mi CV.pdf"/);
  await assert.rejects(s.servir("logo", id, exp, sig), { code: "UC-GAR-403", status: 403 });
  await assert.rejects(s.servir(tipo, "4", exp, sig), { code: "UC-GAR-403" });
  await assert.rejects(s.servir(tipo, id, exp, sig.replace(/^./, (c) => (c === "a" ? "b" : "a"))), { code: "UC-GAR-403" });
  await assert.rejects(s.servir(tipo, id, "../../x", sig), { code: "UC-GAR-403" });
  await assert.rejects(s.servir("../cv", id, exp, sig), { code: "UC-GAR-403" });
  archivo = "cv_99999999999999999999.pdf";
  await assert.rejects(s.servir(tipo, id, exp, sig), { code: "UC-GAR-403" }, "el archivo cambió");
  archivo = "cv_22222222222222222222.pdf";
  now = new Date(Number(exp) * 1000 + 1);
  await assert.rejects(s.servir(tipo, id, exp, sig), { code: "UC-GAR-403" }, "vencido");
  now = NOW;
  d.files.clear();
  await assert.rejects(s.servir(tipo, id, exp, sig), { code: "UC-GAR-404" });
  await assert.rejects(s.enlace("zip", 3), { code: "UC-GAR-404" });
  const { repo: r2 } = fakeRepo({ archivoDe: async () => null });
  await assert.rejects(GestionE3Service(r2, d.disco, { secret: SECRET }).enlace("cv", 3), { code: "UC-GAR-404" });
  const { repo: r3 } = fakeRepo({ archivoDe: async () => ({ archivo: "../../etc/passwd", nombre: null }) });
  await assert.rejects(GestionE3Service(r3, d.disco, { secret: SECRET }).enlace("cv", 3), { code: "UC-GAR-404" });
});

test("logo SVG: inline, image/svg+xml y CSP sandbox", async () => {
  const d = fakeDisco();
  await d.disco.guardar("logo", "logo_55555555555555555555.svg", SVG);
  const { repo } = fakeRepo({ archivoDe: async () => ({ archivo: "logo_55555555555555555555.svg", nombre: "m.svg" }) });
  const s = GestionE3Service(repo, d.disco, { secret: SECRET, now: () => NOW });
  const [, , , tipo, id, exp, sig] = (await s.enlace("logo", 5)).url.split("/");
  const f = await s.servir(tipo, id, exp, sig);
  assert.equal(f.headers["Content-Type"], "image/svg+xml");
  assert.match(f.headers["Content-Disposition"], /^inline;/);
  assert.equal(f.headers["Content-Security-Policy"], "default-src 'none'; style-src 'unsafe-inline'; sandbox");
});
