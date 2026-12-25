import assert from "node:assert/strict";
import test from "node:test";
import { PNG, SVG } from "../../gestion/core/domain/archivos.fixtures.js";
import type { Entidad, EntidadKey } from "./domain/entidades.js";
import { UcdayService, type IUcdayArchivosPort, type IUcdayRepository } from "./ucdayService.js";

/** Repo en memoria: filas por entidad con su edicion_id. */
const fakeRepo = () => {
  const ediciones = new Map<number, any>([
    [1, { id: 1, nombre: "UD 2026", anio: 2026, fecha_evento: "2026-09-12", event_id: null }],
    [2, { id: 2, nombre: "UD 2027", anio: 2027, fecha_evento: null, event_id: null }],
  ]);
  const rows = new Map<string, any[]>();
  const config: Record<string, string | null> = {};
  let seq = 100;
  const tabla = (k: string) => rows.get(k) ?? (rows.set(k, []), rows.get(k)!);
  const repo: IUcdayRepository = {
    listEdiciones: async () => [...ediciones.values()],
    getEdicion: async (id) => ediciones.get(id) ?? null,
    eventoExiste: async (id) => id === "fe1107f0-368a-45c5-a963-68d552fc6b8e",
    createEdicion: async (d) => (ediciones.set(++seq, { id: seq, ...d }), seq),
    updateEdicion: async (id, d) => (ediciones.set(id, { id, ...d }), true),
    contarDatosEdicion: async (id) => [...rows.values()].flat().filter((r) => r.edicion_id === id).length,
    deleteEdicion: async (id) => ediciones.delete(id),
    getConfig: async (claves) => Object.fromEntries(claves.map((c) => [c, config[c] ?? null])),
    setConfig: async (v) => void Object.assign(config, v),
    list: async (e, ed) => {
      const r = tabla(e.key).filter((x) => x.edicion_id === ed);
      return { rows: r, total: r.length };
    },
    get: async (e, ed, id) => tabla(e.key).find((x) => x.edicion_id === ed && x.id === id) ?? null,
    create: async (e, ed, d, logo) => {
      const id = ++seq;
      tabla(e.key).push({ id, edicion_id: ed, ...d.columnas, ...d.multi, logo_archivo: logo?.archivo ?? null, logo_nombre: logo?.nombre ?? null });
      return id;
    },
    update: async (e, ed, id, d, logo) => {
      const r = tabla(e.key).find((x) => x.edicion_id === ed && x.id === id);
      if (!r) return null;
      const logoAnterior = r.logo_archivo ?? null;
      Object.assign(r, d.columnas, d.multi);
      if (logo !== undefined) Object.assign(r, { logo_archivo: logo?.archivo ?? null, logo_nombre: logo?.nombre ?? null });
      return { logoAnterior };
    },
    remove: async (e, ed, id) => {
      const t = tabla(e.key);
      const i = t.findIndex((x) => x.edicion_id === ed && x.id === id);
      if (i < 0) return null;
      const [r] = t.splice(i, 1);
      return { logo: r.logo_archivo ?? null };
    },
    idsEnEdicion: async (rel: EntidadKey, ed, ids) => tabla(rel).filter((x) => x.edicion_id === ed && ids.includes(x.id)).map((x) => x.id),
    idsPorNombre: async (rel, ed) => tabla(rel).filter((x) => x.edicion_id === ed).map((x) => ({ id: x.id, label: String(x.nombre ?? x.nombre_apellido ?? x.id) })),
    sugerencias: async () => [],
    logoDe: async (id) => {
      const r = tabla("empresas").find((x) => x.id === id);
      return r ? { archivo: r.logo_archivo, nombre: r.logo_nombre } : null;
    },
    opciones: async () => ({}) as any,
    dashboard: async () => ({}) as any,
    filasParaCopiar: async (e, desde, hacia, ids) => ({
      fuente: tabla(e).filter((x) => x.edicion_id === desde && (!ids || ids.includes(x.id))).map((x) => ({ origen_id: null, ...x })),
      destino: tabla(e).filter((x) => x.edicion_id === hacia).map((x) => ({ id: x.id, origen_id: x.origen_id ?? null, nombre: x.nombre })),
    }),
    insertarCopias: async (e, hacia, items) => {
      for (const it of items) {
        tabla(e).push({ id: ++seq, edicion_id: hacia, nombre: it.fila.nombre, origen_id: it.fila.origen_id ?? it.fila.id, estado_confirmacion: e === "empresas" ? "Esperando respuesta" : undefined, logo_archivo: it.logo?.archivo ?? null });
      }
      return { insertadas: items.map((i) => i.fila.id), omitidas: [] };
    },
    datosComparativo: async () => ({ ediciones: [], empresas: [], ingresos: [], egresos: [], staff: [], asistentes: [], areas: [] }),
  };
  return { repo, rows: tabla, config };
};

const fakeArchivos = () => {
  const guardados = new Map<string, Buffer>();
  const borrados: string[] = [];
  const archivos: IUcdayArchivosPort = {
    guardar: async (_t, a, c) => void guardados.set(a, c),
    borrar: async (_t, a) => void (a && (borrados.push(a), guardados.delete(a))),
    ubicar: async (_t, a) => (guardados.has(a) ? { path: `/x/${a}`, size: guardados.get(a)!.length } : null),
    leer: async (_t, a) => {
      const b = guardados.get(a);
      if (!b) throw new Error("no existe");
      return b;
    },
  };
  return { archivos, guardados, borrados };
};

const setup = (http: (u: string) => Promise<unknown | null> = async () => null, now = () => Date.parse("2026-12-24T12:00:00Z")) => {
  const r = fakeRepo();
  const a = fakeArchivos();
  const service = UcdayService(r.repo, a.archivos, { secret: "test-secret", httpGetJson: http, now });
  return { service, ...r, ...a };
};

test("CRUD: alta en la edición pedida; otra edición no ve ni toca el registro (IDOR)", async () => {
  const { service } = setup();
  const s = (await service.create(1, "staff", { nombre: "Ana", edicion_id: 2 })) as any;
  assert.equal(s.edicion_id, 1);
  await assert.rejects(service.get(2, "staff", s.id), { status: 404 });
  await assert.rejects(service.update(2, "staff", s.id, { nombre: "X" }), { status: 404 });
  await assert.rejects(service.remove(2, "staff", s.id), { status: 404 });
  await assert.rejects(service.list(9, "staff", {}), { status: 404 });
  await assert.rejects(service.list(1, "usuarios", {}), { status: 404 });
});

test("referencias: FK y equipo tienen que ser de la misma edición", async () => {
  const { service } = setup();
  const otra = (await service.create(2, "empresas", { nombre: "Otra" })) as any;
  await assert.rejects(service.create(1, "ingresos", { empresa_id: otra.id }), { status: 400, message: /no existe en esta edición/ });
  const st = (await service.create(2, "staff", { nombre: "Beto" })) as any;
  await assert.rejects(service.create(1, "areas", { nombre: "Hall", equipo: [st.id] }), /alguna persona/);
  const propia = (await service.create(1, "empresas", { nombre: "Propia" })) as any;
  const ing = (await service.create(1, "ingresos", { empresa_id: propia.id, monto: "1.000,00" })) as any;
  assert.equal(ing.monto, 1000);
  // Como uc_parse_decimal: un solo punto es decimal.
  assert.equal(((await service.create(1, "ingresos", { empresa_id: propia.id, monto: "1.5" })) as any).monto, 1.5);
});

test("logo: se valida por contenido, se guarda con nombre aleatorio y se borra el anterior", async () => {
  const { service, guardados, borrados, rows } = setup();
  await assert.rejects(
    service.create(1, "empresas", { nombre: "E" }, { logo: { originalname: "x.png", size: SVG.length, buffer: SVG } }),
  );
  assert.equal(guardados.size, 0);
  // Datos inválidos: no queda imagen huérfana.
  await assert.rejects(service.create(1, "empresas", {}, { logo: { originalname: "x.png", size: PNG.length, buffer: PNG } }));
  assert.equal(guardados.size, 0);
  const e = (await service.create(1, "empresas", { nombre: "E" }, { logo: { originalname: "mi logo.png", size: PNG.length, buffer: PNG } })) as any;
  assert.equal(guardados.size, 1);
  assert.equal(e.logo.nombre, "mi logo.png");
  assert.ok(!("logo_archivo" in e), "el nombre en disco no se expone");
  const primero = rows("empresas")[0].logo_archivo;
  assert.match(primero, /^logo_[a-f0-9]+\.png$/);
  await service.update(1, "empresas", e.id, { nombre: "E" }, { logo: { originalname: "b.png", size: PNG.length, buffer: PNG } });
  assert.deepEqual(borrados, [primero]);
  const enl = await service.enlaceLogo(1, e.id);
  const [id, exp, sig] = enl.url.split("/").slice(-3);
  const f = await service.servirArchivo("logo", id, exp, sig);
  assert.equal(f.headers["Content-Type"], "image/png");
  assert.equal(f.headers["X-Content-Type-Options"], "nosniff");
  await assert.rejects(service.servirArchivo("logo", id, exp, sig.replace(/^./, sig[0] === "A" ? "B" : "A")), { status: 403 });
  await service.update(1, "empresas", e.id, { nombre: "E", logo_remove: "1" });
  assert.equal(guardados.size, 0);
  await service.remove(1, "empresas", e.id);
});

test("importar: encabezados por etiqueta, FK por nombre, fórmulas neutralizadas, errores por fila", async () => {
  const { service, rows } = setup();
  await service.create(1, "areas", { nombre: "Hall Central", cantidad_espacios: 10 });
  const r = await service.importar(1, "empresas", {
    filas: [
      ["Empresa / Institución", "Área", "Fecha de inscripción", "Columna rara"],
      ["Acme", "hall central", 46277, "x"],
      ["'=HYPERLINK(1)", "No existe", "", ""],
      ["", "", "", ""],
      ["Mala fecha", "", "30/02/2026", ""],
      ["", "Hall Central", "", ""],
    ],
  });
  assert.equal(r.ok, 2);
  assert.equal(r.omitidas, 2);
  assert.equal(r.fkDesconocido, 1);
  assert.equal(r.errores.length, 2);
  const emp = rows("empresas");
  assert.equal(emp[0].fecha_inscripcion, "2026-09-12");
  assert.ok(emp[0].area_id);
  assert.equal(emp[1].nombre, "=HYPERLINK(1)");
  await assert.rejects(service.importar(1, "ingresos", { filas: [["a"], ["b"]] }), { status: 404 });
  await assert.rejects(service.importar(1, "empresas", { filas: "x" }), { status: 400 });
  await assert.rejects(service.importar(1, "empresas", { filas: [["Empresa / Institución"], [{ a: 1 }]] }), { status: 400 });
  await assert.rejects(service.importar(1, "empresas", { filas: [["Empresa / Institución"], ["x".repeat(10001)]] }), { status: 400 });
  const big = [["Empresa / Institución"], ...Array.from({ length: 5001 }, () => ["x"])];
  await assert.rejects(service.importar(1, "empresas", { filas: big }), /5000/);
});

test("exportar: todos los campos, montos y bools como el sistema viejo", async () => {
  const { service } = setup();
  const e = (await service.create(1, "empresas", { nombre: "Acme", es_polo_tic: "1" })) as any;
  await service.create(1, "ingresos", { empresa_id: e.id, monto: "1234,5" });
  const x = await service.exportar(1, "ingresos", {});
  assert.match(x.nombre, /^ingresos_\d{4}-\d{2}-\d{2}/);
  assert.ok(x.headers.includes("Monto (ARS)") || x.headers.some((h) => /Monto/.test(h)));
  assert.ok(x.filas[0].includes("1.234,50"));
  const p = service.plantilla("asistentes");
  assert.deepEqual(p.headers, ["Nombre y apellido", "Teléfono", "Mail"]);
});

test("ediciones: validación, evento vinculado y no se borra una edición con datos", async () => {
  const { service } = setup();
  await assert.rejects(service.createEdicion({ nombre: "", anio: 2027 }), { status: 400 });
  await assert.rejects(service.createEdicion({ nombre: "X", anio: 1999 }), { status: 400 });
  await assert.rejects(service.createEdicion({ nombre: "X", anio: 2027, event_id: "00000000-0000-0000-0000-000000000000" }), { status: 400 });
  const ed = (await service.createEdicion({ nombre: "UD 2028", anio: 2028, fecha_evento: "2028-09-09", copiarDe: 1 })) as any;
  assert.equal(ed.nombre, "UD 2028");
  await service.create(1, "staff", { nombre: "Ana" });
  await assert.rejects(service.deleteEdicion(1), { status: 409 });
  assert.deepEqual(await service.deleteEdicion(2), { id: 2 });
});

test("dólar: manual borra la fecha; auto consulta y registra el intento antes; manual no refresca", async () => {
  let llamadas = 0;
  const { service, config } = setup(async () => (llamadas++, { venta: 1600 }));
  const m = await service.guardarDolar({ modo: "manual", tipo: "blue", cotizacion: "1.550,5" });
  assert.equal(config.cotizacion_dolar, "1550.5");
  assert.equal(config.dolar_actualizado, "");
  assert.equal(m.estado.modo, "manual");
  await assert.rejects(service.refrescarDolar(), { status: 409 });
  await assert.rejects(service.guardarDolar({ modo: "manual", cotizacion: "abc" }), { status: 400 });
  const a = await service.guardarDolar({ modo: "auto", tipo: "blue" });
  assert.equal(a.refresco?.ok, true);
  assert.equal(config.cotizacion_dolar, "1600");
  assert.ok(config.dolar_ultimo_intento);
  assert.equal(llamadas, 1);

  const fallando = setup(async () => null);
  await fallando.service.guardarDolar({ modo: "auto", tipo: "oficial" });
  assert.ok(fallando.config.dolar_ultimo_intento, "el intento queda registrado aunque falle");
  await assert.rejects(fallando.service.refrescarDolar(), { status: 503 });
});

test("entidad recibida no puede ser un nombre de prototipo", async () => {
  const { service } = setup();
  for (const k of ["__proto__", "constructor", "toString"]) await assert.rejects(service.list(1, k, {}), { status: 404 });
  const e: Entidad | undefined = undefined;
  assert.equal(e, undefined);
});

test("multi-edición: nueva edición trayendo empresas y staff; traer de otra edición sin duplicar", async () => {
  const { service, rows, guardados } = setup();
  const logo = "logo_0123456789abcdef0123.png";
  guardados.set(logo, PNG);
  rows("empresas").push(
    { id: 1, edicion_id: 1, nombre: "Acme S.A.", responsable: "Ana", estado_confirmacion: "Aceptado", logo_archivo: logo, logo_nombre: "acme.png" },
    { id: 2, edicion_id: 1, nombre: "Beta", estado_confirmacion: "Rechazada" },
  );
  rows("staff").push({ id: 3, edicion_id: 1, nombre: "Juan", contacto: "123" });
  const ed: any = await service.createEdicion({ nombre: "UD 2028", anio: "2028", copiarDe: 1, copiar: { catalogos: false, empresas: true, staff: true } });
  assert.deepEqual(ed.copiado, { empresas: { copiadas: 2, omitidas: 0 }, staff: { copiadas: 1, omitidas: 0 } });
  const copias = rows("empresas").filter((x) => x.edicion_id === ed.id);
  assert.equal(copias.length, 2);
  // El logo se duplica con otro nombre (borrar una fila no deja a la otra sin logo).
  const c1 = copias.find((x) => x.nombre === "Acme S.A.");
  assert.ok(c1.logo_archivo && c1.logo_archivo !== logo && guardados.has(c1.logo_archivo));
  assert.equal(c1.origen_id, 1);
  // Volver a traer: todo ya está.
  const r = await service.traer(ed.id, "empresas", { desde: 1, todos: true });
  assert.equal(r.copiadas, 0);
  assert.equal(r.omitidas, 2);
  // Candidatos: marcan ya_esta; mismo nombre normalizado cuenta como duplicado.
  rows("empresas").push({ id: 50, edicion_id: 2, nombre: "ACME", estado_confirmacion: "Aceptado" });
  const cand = await service.candidatosCopia(2, "empresas", { desde: 1 });
  assert.deepEqual(cand.rows.map((x: any) => [x.id, x.ya_esta]), [[1, true], [2, false]]);
  // Validaciones: misma edición, módulo no copiable, ids inválidos.
  await assert.rejects(service.traer(2, "empresas", { desde: 2, todos: true }), /otra edición/);
  await assert.rejects(service.traer(2, "ingresos", { desde: 1, todos: true }), /Módulo/);
  await assert.rejects(service.traer(2, "empresas", { desde: 1, ids: ["1; DROP"] }), /al menos un registro/);
  await assert.rejects(service.traer(2, "empresas", { desde: 999, ids: [1] }), /no existe/);
});
