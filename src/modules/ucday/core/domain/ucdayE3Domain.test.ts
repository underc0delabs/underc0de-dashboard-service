import assert from "node:assert/strict";
import test from "node:test";
import { calcularComparativo, identidades, nombreClave, ordenCronologico, type ComparativoDatos } from "./comparativo.js";
import { parseIds, planCopia } from "./copias.js";
import { buscarCoincidencia, dominioDe, instagramDe, parseHistorico, urlOk } from "./historico.js";

test("nombreClave: acentos, signos, S.A./SRL y el prefijo «Cursos»", () => {
  assert.equal(nombreClave("Acme S.A."), "acme");
  assert.equal(nombreClave("ACME SRL"), "acme");
  assert.equal(nombreClave("Educación & Tecnología"), "educacion y tecnologia");
  assert.equal(nombreClave("Cursos Happy Programmer"), "happy programmer");
  assert.equal(nombreClave("#EnMendoza"), "enmendoza");
  assert.equal(nombreClave("Cursos"), "cursos");
  assert.equal(nombreClave("  "), "");
});

test("identidades: por copia (origen_id) y por nombre, transitivas", () => {
  const m = identidades([
    { id: 10, origen_id: null, nombre: "Acme" },
    { id: 20, origen_id: 10, nombre: "Acme Argentina" },
    { id: 30, origen_id: null, nombre: "acme argentina" },
    { id: 40, origen_id: null, nombre: "Otra" },
    { id: 50, origen_id: 999, nombre: "Huérfana" },
  ]);
  assert.equal(m.get(20), m.get(10));
  assert.equal(m.get(30), m.get(10));
  assert.notEqual(m.get(40), m.get(10));
  assert.ok(m.get(50));
});

test("planCopia: salta lo que ya está (misma raíz o nombre) y repetidos del lote", () => {
  const p = planCopia(
    [
      { id: 1, origen_id: null, nombre: "Acme" },
      { id: 2, origen_id: 7, nombre: "Beta" },
      { id: 3, origen_id: null, nombre: "Gamma" },
      { id: 4, origen_id: null, nombre: "GAMMA S.A." },
    ],
    [
      { id: 100, origen_id: 1, nombre: "Acme renombrada" },
      { id: 101, origen_id: 7, nombre: "Beta 2" },
    ],
  );
  assert.deepEqual(p.copiar.map((f) => f.id), [3]);
  assert.deepEqual(p.omitidas.map((f) => f.id), [1, 2, 4]);
});

test("parseIds: solo enteros positivos", () => {
  assert.deepEqual(parseIds([1, "2", 2]), [1, 2]);
  assert.equal(parseIds(["1 OR 1=1"]), null);
  assert.equal(parseIds([-1]), null);
  assert.equal(parseIds("1"), null);
});

const datos = (): ComparativoDatos => ({
  ediciones: [
    { id: 3, nombre: "UD 2026", anio: 2026, fecha_evento: "2026-10-12", event_id: null, evento_titulo: null, datos_parciales: false, nota: null, cotizacion_dolar: null },
    { id: 1, nombre: "UD 2024", anio: 2024, fecha_evento: "2024-09-08", event_id: null, evento_titulo: null, datos_parciales: true, nota: "parcial", cotizacion_dolar: null },
    { id: 2, nombre: "UD 2025", anio: 2025, fecha_evento: "2025-09-06", event_id: null, evento_titulo: null, datos_parciales: true, nota: "parcial", cotizacion_dolar: null },
  ],
  empresas: [
    { id: 100, edicion_id: 3, origen_id: null, nombre: "Acme", estado_confirmacion: "Aceptado", area_id: 1, rol_sitio: null, nivel_sitio: null },
    { id: 101, edicion_id: 3, origen_id: null, nombre: "Nueva", estado_confirmacion: "Aceptado", area_id: null, rol_sitio: null, nivel_sitio: null },
    { id: 102, edicion_id: 3, origen_id: null, nombre: "No fue", estado_confirmacion: "Rechazada", area_id: null, rol_sitio: null, nivel_sitio: null },
    { id: 200, edicion_id: 1, origen_id: 100, nombre: "ACME SA", estado_confirmacion: "Aceptado", area_id: null, rol_sitio: "sponsor", nivel_sitio: null },
    { id: 201, edicion_id: 2, origen_id: null, nombre: "acme", estado_confirmacion: "Aceptado", area_id: null, rol_sitio: "aliado", nivel_sitio: null },
  ],
  ingresos: [
    { edicion_id: 3, empresa_id: 100, nivel: "Oro", ars: 1000, usd: 10, ars_pago: 500, usd_pago: 10 },
    { edicion_id: 3, empresa_id: 101, nivel: null, ars: 200, usd: 0, ars_pago: 0, usd_pago: 0 },
  ],
  egresos: [{ edicion_id: 3, presupuesto: 300, previsto: 250 }],
  staff: [{ edicion_id: 3, total: 30, voluntarios: 12 }],
  asistentes: [],
  areas: [{ edicion_id: 3, areas: 2, capacidad: 10 }],
});

test("comparativo: orden por fecha, nuevas/recurrentes, sponsors, cotización y balance", () => {
  const c = calcularComparativo(datos(), 1000);
  assert.deepEqual(c.ediciones.map((e) => e.anio), [2024, 2025, 2026]);
  const [e24, e25, e26] = c.ediciones;
  assert.deepEqual(e24.empresas, { inscriptas: 1, confirmadas: 1, nuevas: 1, recurrentes: 0 });
  assert.deepEqual(e25.empresas, { inscriptas: 1, confirmadas: 1, nuevas: 0, recurrentes: 1 });
  assert.deepEqual(e26.empresas, { inscriptas: 3, confirmadas: 2, nuevas: 1, recurrentes: 1 });
  assert.equal(e24.sponsors.cantidad, 1); // del sitio
  assert.equal(e25.sponsors.cantidad, 0); // aliado no es sponsor
  assert.equal(e26.sponsors.cantidad, 2);
  assert.equal(e26.cotizacion.fuente, "actual");
  assert.equal(e26.recaudado.totalArs, 1000 + 200 + 10 * 1000);
  assert.equal(e26.recaudado.cobradoTotalArs, 500 + 10 * 1000);
  assert.equal(e26.balance, 500 + 10000 - 300);
  assert.equal(e26.stands.ocupados, 1);
  assert.equal(e26.stands.ocupacionPct, 10);
  // Montos: no se compara contra una edición histórica sin montos.
  assert.equal(e26.crecimiento.recaudadoTotalArs, null);
  assert.equal(e26.crecimiento.empresasConfirmadas, 100);
  assert.equal(c.topAsistencia[0].nombre, "Acme");
  assert.equal(c.topAsistencia[0].ediciones, 3);
  assert.deepEqual(c.topAsistencia[0].anios, [2024, 2025, 2026]);
  assert.equal(c.topAporte[0].aporteArs, 11000);
  assert.equal(c.empresasDistintas, 2);
});

test("comparativo: la cotización fijada en la edición manda", () => {
  const d = datos();
  d.ediciones[0].cotizacion_dolar = 1500;
  const c = calcularComparativo(d, 1000);
  const e26 = c.ediciones.find((e) => e.anio === 2026)!;
  assert.equal(e26.cotizacion.fuente, "edicion");
  assert.equal(e26.recaudado.totalArs, 1200 + 15000);
  const sin = calcularComparativo(datos(), 0).ediciones.find((e) => e.anio === 2026)!;
  assert.equal(sin.cotizacion.fuente, "ninguna");
  assert.equal(sin.recaudado.totalArs, 1200);
});

test("ordenCronologico: sin fecha usa el año", () => {
  const o = ordenCronologico([
    { id: 1, anio: 2027, fecha_evento: null },
    { id: 2, anio: 2026, fecha_evento: "2026-10-12" },
  ]);
  assert.deepEqual(o.map((x) => x.id), [2, 1]);
});

test("histórico: limpia, omite organizador y «Sin identificar», une repetidas", () => {
  const eds = parseHistorico({
    ediciones: [
      {
        anio: 2025,
        nombre: "Underc0de Day 2025",
        fecha: "2025-09-06",
        fuente: ["2025/index.html"],
        notas: "Dos días.",
        empresas: [
          { nombre: "Underc0de", rol: "organizador" },
          { nombre: "Sin identificar (partner 45)", rol: "aliado" },
          { nombre: "Acme", rol: "aliado", web: "javascript:alert(1)" },
          { nombre: "ACME S.A.", rol: "sponsor", web: "https://www.instagram.com/acme.ok/" },
        ],
      },
      { anio: 2024, fecha: "2024-02-30", empresas: [] },
    ],
  });
  assert.deepEqual(eds.map((e) => e.anio), [2024, 2025]);
  assert.equal(eds[0].fecha, null);
  const e = eds[1];
  assert.equal(e.empresas.length, 1);
  assert.equal(e.empresas[0].rol, "sponsor");
  assert.equal(e.empresas[0].web, null);
  assert.equal(e.empresas[0].instagram, "https://www.instagram.com/acme.ok/");
  assert.equal(e.omitidas.length, 3);
  assert.match(e.nota, /^Edición histórica: solo empresas del sitio público, sin montos\./);
  assert.match(e.nota, /Dos días\./);
  assert.throws(() => parseHistorico({ ediciones: [{ anio: "x", empresas: [] }] }));
  assert.throws(() => parseHistorico({}));
});

test("histórico: coincidencias fuertes y dudosas", () => {
  const cands = [
    { id: 5, edicion_id: 3, origen_id: null, nombre: "Happy Programmer", web: "https://www.cursoshappyprogrammer.com", instagram: null },
    { id: 6, edicion_id: 3, origen_id: null, nombre: "Tienda OP", web: null, instagram: "@tiendaop" },
    { id: 7, edicion_id: 3, origen_id: null, nombre: "Universidad de Mendoza", web: null, instagram: null },
  ];
  assert.equal(buscarCoincidencia({ nombre: "Cursos Happy Programmer", web: null, instagram: null }, cands).match?.id, 5);
  assert.equal(buscarCoincidencia({ nombre: "TiendaOP", web: null, instagram: null }, cands).match?.id, 6);
  assert.equal(buscarCoincidencia({ nombre: "Otra cosa", web: null, instagram: "https://instagram.com/tiendaop" }, cands).match?.id, 6);
  assert.equal(buscarCoincidencia({ nombre: "HP Cursos", web: "https://cursoshappyprogrammer.com/x", instagram: null }, cands).match?.id, 5);
  const d = buscarCoincidencia({ nombre: "Mendoza", web: null, instagram: null }, cands);
  assert.equal(d.match, null);
  assert.deepEqual(d.dudosas.map((x) => x.id), [7]);
  assert.equal(dominioDe("https://instagram.com/x"), null);
  assert.equal(instagramDe("https://www.instagram.com/p/abc"), null);
  assert.equal(urlOk("https://user:pw@x.com"), null);
});
