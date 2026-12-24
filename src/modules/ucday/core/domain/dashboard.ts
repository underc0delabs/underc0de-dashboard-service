/**
 * Dashboard de una edición (dashboard.php). Las cuentas son exactamente las del sistema viejo:
 * - "Balance estimado" = cobrado en PESOS (estado Pago) − presupuesto de egresos. No incluye USD.
 * - "Evolución de la recaudación": acumulado POR DÍA de la fecha de inscripción de la empresa
 *   (no de la fecha de pago), solo pesos; se rellenan todos los días entre la primera y la última
 *   fecha (tope 1500 días). El título del panel lo dice así (el viejo decía "por mes": bug 21).
 * - "Con stand asignado" = empresa con área (no mira stand_asignado).
 * - Totales unificados con la cotización guardada (no se consulta la API al armar el tablero).
 */
export type DashboardDatos = {
  totalEmpresas: number;
  totalAsistentes: number;
  staff: { total: number; seguro: number; voluntario: number; remera: number };
  ingresos: { registros: number; total: number; pagado: number; usdTotal: number; usdPagado: number };
  egresos: { presupuesto: number; previsto: number };
  porEstado: Array<{ k: string; v: number }>;
  porConfirmacion: Array<{ k: string; total: number; conStand: number }>;
  porNivel: Array<{ k: string; v: number }>;
  evolucion: Array<{ d: string; comprometido: number; cobrado: number }>;
  disponibilidad: Array<{ id: number; text: string; cap: number; ocupados: number; disp: number }>;
  areas: Array<{ nombre: string; encargado: string | null; equipo: number }>;
};

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MESES_LARGO = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** Serie diaria acumulada (rellena los días sin datos). */
export const evolucionDiaria = (rows: DashboardDatos["evolucion"]) => {
  const labels: string[] = [];
  const comprometido: number[] = [];
  const cobrado: number[] = [];
  if (!rows.length) return { labels, comprometido, cobrado };
  const by = new Map(rows.map((r) => [r.d, r]));
  let cursor = Date.parse(`${rows[0].d}T00:00:00Z`);
  const end = Date.parse(`${rows[rows.length - 1].d}T00:00:00Z`);
  let accC = 0;
  let accP = 0;
  for (let guard = 0; cursor <= end && guard < 1500; guard++, cursor += 86400000) {
    const d = new Date(cursor);
    const key = d.toISOString().slice(0, 10);
    const r = by.get(key);
    if (r) {
      accC += r.comprometido;
      accP += r.cobrado;
    }
    labels.push(`${d.getUTCDate()} ${MESES[d.getUTCMonth()]}`);
    comprometido.push(Math.round(accC * 100) / 100);
    cobrado.push(Math.round(accP * 100) / 100);
  }
  return { labels, comprometido, cobrado };
};

/** "12 de septiembre de 2026" */
export const fechaLarga = (ymd: string | null): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd ?? "");
  if (!m) return ymd ?? "";
  return `${Number(m[3])} de ${MESES_LARGO[Number(m[2]) - 1]} de ${m[1]}`;
};

const CONFIRMACIONES = ["Aceptado", "Esperando respuesta", "Rechazada"];

export const calcularDashboard = (
  ed: { id: number; nombre: string; fecha_evento: string | null },
  d: DashboardDatos,
  cotizacion: number,
) => {
  const i = d.ingresos;
  const cot = cotizacion > 0 ? cotizacion : 0;
  const standsTotal = d.disponibilidad.reduce((s, a) => s + a.cap, 0);
  const standsOcupados = d.disponibilidad.reduce((s, a) => s + a.ocupados, 0);
  const confirmacion: Record<string, { total: number; conStand: number }> = {};
  for (const k of CONFIRMACIONES) confirmacion[k] = { total: 0, conStand: 0 };
  for (const r of d.porConfirmacion) if (confirmacion[r.k]) confirmacion[r.k] = { total: r.total, conStand: r.conStand };
  const moneda = (cobrado: number, comprometido: number) => ({ cobrado, comprometido, pendiente: comprometido - cobrado });
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    evento: { nombre: ed.nombre, fecha: ed.fecha_evento, fechaTexto: ed.fecha_evento ? fechaLarga(ed.fecha_evento) : "" },
    resumen: {
      empresas: d.totalEmpresas,
      asistentes: d.totalAsistentes,
      ingresosCobrados: i.pagado,
      egresosPresupuestados: d.egresos.presupuesto,
    },
    stands: { total: standsTotal, ocupados: standsOcupados, disponibles: standsTotal - standsOcupados },
    confirmacion,
    staff: { ...d.staff, remerasPendientes: Math.max(0, d.staff.total - d.staff.remera) },
    finanzas: {
      balance: r2(i.pagado - d.egresos.presupuesto),
      comprometido: i.total,
      registros: i.registros,
      gastoPrevisto: d.egresos.previsto,
      presupuesto: d.egresos.presupuesto,
    },
    cotizacion: cot,
    moneda: {
      pesos: moneda(i.pagado, i.total),
      dolares: moneda(i.usdPagado, i.usdTotal),
      totalPesos: moneda(r2(i.pagado + i.usdPagado * cot), r2(i.total + i.usdTotal * cot)),
      totalDolares: cot > 0 ? moneda(r2(i.usdPagado + i.pagado / cot), r2(i.usdTotal + i.total / cot)) : null,
    },
    graficos: {
      estadoPago: { labels: d.porEstado.map((r) => r.k), data: d.porEstado.map((r) => r.v) },
      confirmacion: { labels: d.porConfirmacion.map((r) => r.k), data: d.porConfirmacion.map((r) => r.total) },
      nivel: { labels: d.porNivel.map((r) => r.k), data: d.porNivel.map((r) => r.v) },
      evolucion: evolucionDiaria(d.evolucion),
    },
    disponibilidad: d.disponibilidad,
    areas: d.areas,
  };
};
