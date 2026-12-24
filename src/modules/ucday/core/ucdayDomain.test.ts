import assert from "node:assert/strict";
import test from "node:test";
import { PNG, SVG } from "../../gestion/core/domain/archivos.fixtures.js";
import { crearEnlace, enlaceValido, nombreEnDiscoValido, nombrePorContenido, validarImagen } from "./domain/archivos.js";
import { calcularDashboard, evolucionDiaria, fechaLarga, type DashboardDatos } from "./domain/dashboard.js";
import { consultarDolar, ENFRIAMIENTO_MS, estadoDolar, STALE_MS, tipoValido } from "./domain/dolar.js";
import { ENTIDADES, camposImport, columnasDe, entidadDe, metaPublica } from "./domain/entidades.js";
import {
  UcdayInputError,
  formatoMonto,
  likePattern,
  normalizarFecha,
  parseBool,
  parseDecimal,
  parseEntidad,
  toId,
} from "./domain/valores.js";

test("parseDecimal acepta los formatos de uc_parse_decimal", () => {
  assert.equal(parseDecimal("1500.5"), 1500.5);
  assert.equal(parseDecimal("1.500,50"), 1500.5);
  assert.equal(parseDecimal("1500,5"), 1500.5);
  assert.equal(parseDecimal("1.234.567"), 1234567);
  assert.equal(parseDecimal("1,234.56"), 1234.56);
  assert.equal(parseDecimal("$ 2.000"), 2);
  assert.equal(parseDecimal(""), 0);
  assert.equal(parseDecimal("abc"), 0);
  assert.ok(Number.isNaN(parseDecimal("abc", true)));
});

test("toId, parseBool, normalizarFecha y likePattern", () => {
  assert.equal(toId("12"), 12);
  assert.equal(toId("0"), null);
  assert.equal(toId("1e3"), null);
  assert.equal(toId("99999999999"), null);
  for (const v of ["1", "Sí", "si", "TRUE", "x", "yes", "verdadero"]) assert.equal(parseBool(v), true, v);
  for (const v of ["0", "no", "", "falso"]) assert.equal(parseBool(v), false, v);
  assert.equal(normalizarFecha("2026-09-12"), "2026-09-12");
  assert.equal(normalizarFecha("12/9/2026"), "2026-09-12");
  assert.equal(normalizarFecha(46277), "2026-09-12");
  assert.equal(normalizarFecha("31/02/2026"), null);
  assert.equal(normalizarFecha("mañana"), null);
  assert.equal(likePattern("50%_a\\"), "%50\\%\\_a\\\\%");
  assert.equal(formatoMonto(1234.5), "1.234,50");
});

test("parseEntidad: solo los campos de la entidad, enums y topes validados", () => {
  const d = parseEntidad(ENTIDADES.ingresos, {
    empresa_id: "3",
    monto: "1.500,50",
    estado_pago: "Pago",
    edicion_id: 99,
    id: 5,
    created_at: "x",
  });
  assert.equal(d.columnas.empresa_id, 3);
  assert.equal(d.columnas.monto, 1500.5);
  assert.equal(d.columnas.estado_pago, "Pago");
  assert.equal(d.columnas.envio_factura, false);
  assert.ok(!("edicion_id" in d.columnas) && !("id" in d.columnas) && !("created_at" in d.columnas));
  // enum vacío → default
  assert.equal(parseEntidad(ENTIDADES.ingresos, { empresa_id: 1 }).columnas.estado_pago, "Deuda");
  assert.throws(() => parseEntidad(ENTIDADES.ingresos, { empresa_id: 1, estado_pago: "Regalado" }), UcdayInputError);
  assert.throws(() => parseEntidad(ENTIDADES.ingresos, {}), /obligatorio/);
  assert.throws(() => parseEntidad(ENTIDADES.ingresos, { empresa_id: 1, monto: "-5" }), /negativo/);
  assert.throws(() => parseEntidad(ENTIDADES.staff, { nombre: "x".repeat(121) }), /120/);
  assert.throws(() => parseEntidad(ENTIDADES.staff, { nombre: { $ne: 1 } }), UcdayInputError);
  const a = parseEntidad(ENTIDADES.areas, { nombre: "Hall", equipo: ["2", "2", "3"] });
  assert.deepEqual(a.multi.equipo, [2, 3]);
  assert.throws(() => parseEntidad(ENTIDADES.areas, { nombre: "Hall", equipo: ["x"] }), UcdayInputError);
});

test("metadatos: módulos, import sin imagen ni multiselect, entidad desconocida", () => {
  assert.equal(entidadDe("empresas")?.key, "empresas");
  assert.equal(entidadDe("usuarios"), null);
  assert.equal(entidadDe("__proto__"), null);
  assert.ok(!camposImport(ENTIDADES.empresas).some((c) => c.type === "image"));
  assert.ok(!columnasDe(ENTIDADES.areas).some((c) => c.type === "multiselect_fk"));
  const meta = metaPublica();
  assert.ok(Array.isArray(meta) || typeof meta === "object");
});

test("dólar: estado, vencida a las 6 h, enfriamiento de 10 min, solo en auto", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const fresco = estadoDolar({ dolar_modo: "auto", cotizacion_dolar: "1570", dolar_actualizado: new Date(now - 3600e3).toISOString() }, now);
  assert.equal(fresco.stale, false);
  assert.equal(fresco.valor, 1570);
  const viejo = { dolar_modo: "auto", cotizacion_dolar: "1570", dolar_actualizado: new Date(now - STALE_MS - 1).toISOString() };
  assert.equal(estadoDolar(viejo, now).stale, true);
  assert.equal(estadoDolar({ ...viejo, dolar_ultimo_intento: new Date(now - ENFRIAMIENTO_MS + 1000).toISOString() }, now).stale, false);
  assert.equal(estadoDolar({ ...viejo, dolar_modo: "manual" }, now).stale, false);
  assert.equal(tipoValido("cripto"), "cripto");
  assert.equal(tipoValido("../x"), "oficial");
});

test("dólar: DolarApi y, si falla, Bluelytics (solo oficial/blue)", async () => {
  const urls: string[] = [];
  const ok = await consultarDolar("blue", async (u) => (urls.push(u), { venta: 1234.567 }));
  assert.deepEqual(ok, { valor: 1234.57, fuente: "DolarApi" });
  assert.equal(urls[0], "https://dolarapi.com/v1/dolares/blue");
  const fb = await consultarDolar("oficial", async (u) => (u.includes("bluelytics") ? { oficial: { value_sell: 1500 } } : null));
  assert.deepEqual(fb, { valor: 1500, fuente: "Bluelytics" });
  let llamadas = 0;
  assert.equal(await consultarDolar("bolsa", async () => (llamadas++, null)), null);
  assert.equal(llamadas, 1, "bolsa (MEP) no tiene respaldo en Bluelytics");
  assert.equal(await consultarDolar("oficial", async () => ({ venta: 0 })), null);
});

const datos = (): DashboardDatos => ({
  totalEmpresas: 10,
  totalAsistentes: 0,
  staff: { total: 5, seguro: 1, voluntario: 2, remera: 3 },
  ingresos: { registros: 3, total: 1000, pagado: 600, usdTotal: 100, usdPagado: 50 },
  egresos: { presupuesto: 400, previsto: 300 },
  porEstado: [{ k: "Pago", v: 2 }],
  porConfirmacion: [{ k: "Aceptado", total: 4, conStand: 3 }],
  porNivel: [],
  evolucion: [
    { d: "2026-09-01", comprometido: 100, cobrado: 50 },
    { d: "2026-09-03", comprometido: 200, cobrado: 0 },
  ],
  disponibilidad: [{ id: 1, text: "Hall", cap: 10, ocupados: 4, disp: 6 }],
  areas: [],
});

test("dashboard: balance solo en pesos, totales con la cotización, evolución diaria", () => {
  const r = calcularDashboard({ id: 1, nombre: "UD 2026", fecha_evento: "2026-09-12" }, datos(), 1000);
  assert.equal(r.finanzas.balance, 200);
  assert.equal(r.moneda.totalPesos.cobrado, 600 + 50 * 1000);
  assert.equal(r.moneda.totalDolares?.comprometido, 101);
  assert.equal(r.staff.remerasPendientes, 2);
  assert.deepEqual(r.stands, { total: 10, ocupados: 4, disponibles: 6 });
  assert.equal(r.confirmacion["Rechazada"].total, 0);
  assert.equal(r.evento.fechaTexto, "12 de septiembre de 2026");
  assert.deepEqual(r.graficos.evolucion.labels, ["1 sep", "2 sep", "3 sep"]);
  assert.deepEqual(r.graficos.evolucion.comprometido, [100, 100, 300]);
  assert.equal(calcularDashboard({ id: 1, nombre: "x", fecha_evento: null }, datos(), 0).moneda.totalDolares, null);
  assert.deepEqual(evolucionDiaria([]), { labels: [], comprometido: [], cobrado: [] });
  assert.equal(fechaLarga("x"), "x");
});

test("archivos: imagen por contenido, sin SVG, nombres seguros y enlaces firmados", () => {
  assert.equal(validarImagen({ originalname: "logo.jpg", size: PNG.length, buffer: PNG }).ext, "png");
  assert.throws(() => validarImagen({ originalname: "x.svg", size: SVG.length, buffer: SVG }));
  assert.throws(() => validarImagen({ originalname: "x.png", size: 4 * 1024 * 1024, buffer: PNG }));
  const n = nombrePorContenido("logo", "png", PNG);
  assert.equal(n, nombrePorContenido("logo", "png", PNG));
  assert.ok(nombreEnDiscoValido("logo", n));
  assert.ok(!nombreEnDiscoValido("logo", "../../etc/passwd"));
  const now = Date.parse("2026-12-24T12:00:00Z");
  const e = crearEnlace("s3cr3t", "logo", 7, n, now);
  assert.ok(enlaceValido("s3cr3t", "logo", 7, n, e.exp, e.sig, now));
  assert.ok(!enlaceValido("s3cr3t", "logo", 8, n, e.exp, e.sig, now), "otro id");
  assert.ok(!enlaceValido("otra", "logo", 7, n, e.exp, e.sig, now), "otra clave");
  assert.ok(!enlaceValido("s3cr3t", "logo", 7, n, e.exp, e.sig, now + 20 * 60e3), "vencido");
});
