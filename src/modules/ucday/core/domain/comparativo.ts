/**
 * Underc0de Day multi-edición (E3): identidad de empresas y staff entre ediciones y el comparativo
 * de todas las ediciones. Todo puro (sin base de datos): el repositorio trae filas y esto cuenta.
 *
 * Identidad: una empresa (o persona del staff) es "la misma" en dos ediciones si
 *   - una es copia de la otra (origen_id apunta a la fila raíz de la que se copió), o
 *   - tienen el mismo nombre normalizado (nombreClave), para lo cargado a mano o importado.
 * Se arma con union-find: la identidad es transitiva (copia de una copia, o mismo nombre en 2024 y
 * copia en 2027).
 */

const PREFIJOS = new Set(["cursos", "curso"]);
const SUFIJOS = new Set(["sa", "srl", "sas", "sau", "inc", "llc", "ltd", "ltda", "spa", "sl", "co", "corp"]);

/** Nombre comparable: minúsculas, sin acentos ni signos, sin "S.A." / "SRL" / "Inc" al final. */
export const nombreClave = (s: unknown): string => {
  let t = String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " y ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  // "S.A." / "S.R.L." quedan "s a" / "s r l": se juntan antes de mirar el sufijo.
  t = t.replace(/(^| )(s a s|s a u|s r l|s a)$/, (_m, pre: string, suf: string) => `${pre}${suf.replace(/ /g, "")}`);
  const partes = t.split(" ").filter(Boolean);
  while (partes.length > 1 && SUFIJOS.has(partes[partes.length - 1])) partes.pop();
  // "Cursos Happy Programmer" = "Happy Programmer".
  while (partes.length > 1 && PREFIJOS.has(partes[0])) partes.shift();
  return partes.join(" ");
};

export type FilaIdentidad = { id: number; origen_id: number | null; nombre: string };

/** Devuelve id → clave de identidad ("r<id raíz>"), uniendo por origen_id y por nombre normalizado. */
export const identidades = (filas: FilaIdentidad[]): Map<number, string> => {
  const padre = new Map<number, number>();
  const raiz = (x: number): number => {
    let r = x;
    for (let guard = 0; padre.get(r) !== r && guard < 100000; guard++) r = padre.get(r)!;
    return r;
  };
  const unir = (a: number, b: number) => {
    const ra = raiz(a);
    const rb = raiz(b);
    if (ra === rb) return;
    // La raíz es siempre el id más chico (estable entre llamadas).
    if (ra < rb) padre.set(rb, ra);
    else padre.set(ra, rb);
  };
  for (const f of filas) padre.set(f.id, f.id);
  const porNombre = new Map<string, number>();
  for (const f of filas) {
    if (f.origen_id !== null && f.origen_id !== undefined) {
      if (!padre.has(f.origen_id)) padre.set(f.origen_id, f.origen_id);
      unir(f.id, f.origen_id);
    }
    const k = nombreClave(f.nombre);
    if (!k) continue;
    const otro = porNombre.get(k);
    if (otro === undefined) porNombre.set(k, f.id);
    else unir(f.id, otro);
  }
  const out = new Map<number, string>();
  for (const f of filas) out.set(f.id, `r${raiz(f.id)}`);
  return out;
};

/* ---------------------------------------------------------------- comparativo */

export type EdicionComp = {
  id: number;
  nombre: string;
  anio: number;
  fecha_evento: string | null;
  event_id: string | null;
  evento_titulo: string | null;
  datos_parciales: boolean;
  nota: string | null;
  cotizacion_dolar: number | null;
};

export type ComparativoDatos = {
  ediciones: EdicionComp[];
  /** Todas las empresas de todas las ediciones. */
  empresas: Array<{
    id: number;
    edicion_id: number;
    origen_id: number | null;
    nombre: string;
    estado_confirmacion: string;
    area_id: number | null;
    rol_sitio: string | null;
    nivel_sitio: string | null;
  }>;
  /** Ingresos sumados por empresa y nivel. */
  ingresos: Array<{ edicion_id: number; empresa_id: number; nivel: string | null; ars: number; usd: number; ars_pago: number; usd_pago: number }>;
  egresos: Array<{ edicion_id: number; presupuesto: number; previsto: number }>;
  staff: Array<{ edicion_id: number; total: number; voluntarios: number }>;
  asistentes: Array<{ edicion_id: number; total: number }>;
  areas: Array<{ edicion_id: number; areas: number; capacidad: number }>;
};

export type CotizacionUsada = { valor: number; fuente: "edicion" | "actual" | "ninguna"; texto: string };

const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (cur: number, prev: number | null | undefined): number | null =>
  prev === null || prev === undefined || !(prev > 0) ? null : Math.round(((cur - prev) / prev) * 1000) / 10;

/** Orden cronológico: fecha del evento (o 1/1 del año), después id. */
export const ordenCronologico = <T extends { id: number; anio: number; fecha_evento: string | null }>(eds: T[]): T[] =>
  [...eds].sort((a, b) => {
    const fa = a.fecha_evento || `${a.anio}-01-01`;
    const fb = b.fecha_evento || `${b.anio}-01-01`;
    return fa < fb ? -1 : fa > fb ? 1 : a.id - b.id;
  });

const fmtPesos = (n: number) => `$ ${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const cotizacionDe = (ed: EdicionComp, actual: number): CotizacionUsada => {
  if (ed.cotizacion_dolar !== null && ed.cotizacion_dolar > 0) {
    return { valor: ed.cotizacion_dolar, fuente: "edicion", texto: `${fmtPesos(ed.cotizacion_dolar)} (fijada en la edición)` };
  }
  if (actual > 0) return { valor: actual, fuente: "actual", texto: `${fmtPesos(actual)} (cotización actual)` };
  return { valor: 0, fuente: "ninguna", texto: "sin cotización: los USD no se suman al total" };
};

/** Empresa que "fue": confirmó (Aceptado). Las ediciones históricas se importan como Aceptado. */
const participo = (e: { estado_confirmacion: string }) => e.estado_confirmacion === "Aceptado";

export const calcularComparativo = (d: ComparativoDatos, cotizacionActual: number) => {
  const eds = ordenCronologico(d.ediciones);
  const ident = identidades(d.empresas);
  const nombrePorIdent = new Map<string, { nombre: string; orden: number }>();
  const ordenEd = new Map(eds.map((e, i) => [e.id, i]));
  const cot = new Map(eds.map((e) => [e.id, cotizacionDe(e, cotizacionActual)]));

  // Ingresos por empresa (para sponsors y aportes).
  const ingPorEmpresa = new Map<number, { ars: number; usd: number; ars_pago: number; usd_pago: number; niveles: Set<string> }>();
  for (const i of d.ingresos) {
    const x = ingPorEmpresa.get(i.empresa_id) ?? { ars: 0, usd: 0, ars_pago: 0, usd_pago: 0, niveles: new Set<string>() };
    x.ars += i.ars;
    x.usd += i.usd;
    x.ars_pago += i.ars_pago;
    x.usd_pago += i.usd_pago;
    x.niveles.add(i.nivel || "Sin nivel");
    ingPorEmpresa.set(i.empresa_id, x);
  }

  // Identidades que participaron en cada edición (para nuevas / recurrentes) y por identidad.
  const vistas = new Set<string>();
  const porIdent = new Map<string, { ediciones: Set<number>; anios: Set<number>; aporte: number; sponsor: number }>();
  const filas = eds.map((ed, idx) => {
    const emp = d.empresas.filter((e) => e.edicion_id === ed.id);
    const c = cot.get(ed.id)!;
    for (const e of emp) {
      const k = ident.get(e.id)!;
      const o = ordenEd.get(ed.id) ?? 0;
      const prev = nombrePorIdent.get(k);
      if (!prev || o >= prev.orden) nombrePorIdent.set(k, { nombre: e.nombre, orden: o });
    }
    const participantes = emp.filter(participo);
    const identsEd = new Set(participantes.map((e) => ident.get(e.id)!));
    let nuevas = 0;
    let recurrentes = 0;
    for (const k of identsEd) {
      if (vistas.has(k)) recurrentes++;
      else nuevas++;
    }
    for (const k of identsEd) vistas.add(k);

    // Sponsors: empresa con ingresos cargados, o marcada como sponsor en el sitio público (histórico).
    const porNivel = new Map<string, { empresas: number; ars: number; usd: number }>();
    let sponsors = 0;
    for (const e of emp) {
      const ing = ingPorEmpresa.get(e.id);
      const esSponsor = !!ing || (e.rol_sitio ?? "").toLowerCase() === "sponsor";
      if (!esSponsor) continue;
      sponsors++;
      const niveles = ing ? [...ing.niveles] : [e.nivel_sitio || "Sin nivel"];
      for (const n of niveles) {
        const x = porNivel.get(n) ?? { empresas: 0, ars: 0, usd: 0 };
        x.empresas++;
        porNivel.set(n, x);
      }
    }
    for (const i of d.ingresos.filter((x) => x.edicion_id === ed.id)) {
      const n = i.nivel || "Sin nivel";
      const x = porNivel.get(n) ?? { empresas: 0, ars: 0, usd: 0 };
      x.ars += i.ars;
      x.usd += i.usd;
      porNivel.set(n, x);
    }
    // Aportes por identidad (total comprometido, USD convertido con la cotización de la edición).
    for (const e of emp) {
      const k = ident.get(e.id)!;
      const x = porIdent.get(k) ?? { ediciones: new Set<number>(), anios: new Set<number>(), aporte: 0, sponsor: 0 };
      if (participo(e)) {
        x.ediciones.add(ed.id);
        x.anios.add(ed.anio);
      }
      const ing = ingPorEmpresa.get(e.id);
      if (ing) x.aporte += ing.ars + ing.usd * c.valor;
      if (ing || (e.rol_sitio ?? "").toLowerCase() === "sponsor") x.sponsor++;
      porIdent.set(k, x);
    }

    const ing = d.ingresos.filter((x) => x.edicion_id === ed.id);
    const sum = (f: (x: (typeof ing)[number]) => number) => r2(ing.reduce((s, x) => s + f(x), 0));
    const ars = sum((x) => x.ars);
    const usd = sum((x) => x.usd);
    const arsPago = sum((x) => x.ars_pago);
    const usdPago = sum((x) => x.usd_pago);
    const egr = d.egresos.find((x) => x.edicion_id === ed.id) ?? { presupuesto: 0, previsto: 0 };
    const st = d.staff.find((x) => x.edicion_id === ed.id) ?? { total: 0, voluntarios: 0 };
    const asis = d.asistentes.find((x) => x.edicion_id === ed.id)?.total ?? 0;
    const ar = d.areas.find((x) => x.edicion_id === ed.id) ?? { areas: 0, capacidad: 0 };
    const ocupados = emp.filter((e) => participo(e) && e.area_id !== null).length;
    const cobradoTotal = r2(arsPago + usdPago * c.valor);
    return {
      orden: idx,
      id: ed.id,
      nombre: ed.nombre,
      anio: ed.anio,
      fecha_evento: ed.fecha_evento,
      event_id: ed.event_id,
      evento_titulo: ed.evento_titulo,
      datos_parciales: ed.datos_parciales,
      nota: ed.nota,
      cotizacion: c,
      empresas: { inscriptas: emp.length, confirmadas: participantes.length, nuevas, recurrentes },
      sponsors: {
        cantidad: sponsors,
        porNivel: [...porNivel.entries()]
          .map(([nivel, x]) => ({ nivel, empresas: x.empresas, ars: r2(x.ars), usd: r2(x.usd) }))
          .sort((a, b) => b.ars + b.usd * c.valor - (a.ars + a.usd * c.valor) || b.empresas - a.empresas || a.nivel.localeCompare(b.nivel)),
      },
      recaudado: {
        ars,
        usd,
        totalArs: r2(ars + usd * c.valor),
        cobradoArs: arsPago,
        cobradoUsd: usdPago,
        cobradoTotalArs: cobradoTotal,
      },
      egresos: { presupuesto: r2(egr.presupuesto), previsto: r2(egr.previsto) },
      /** Cobrado (ARS + USD convertido) − presupuesto de egresos. */
      balance: r2(cobradoTotal - egr.presupuesto),
      staff: { total: st.total, voluntarios: st.voluntarios },
      asistentes: asis,
      stands: {
        areas: ar.areas,
        capacidad: ar.capacidad,
        ocupados,
        ocupacionPct: ar.capacidad > 0 ? Math.round((ocupados / ar.capacidad) * 1000) / 10 : null,
      },
      crecimiento: {} as Record<string, number | null>,
    };
  });

  // Crecimiento contra la edición anterior. Montos: no se comparan contra/desde una edición
  // histórica sin montos (sería un 0 falso).
  for (let i = 1; i < filas.length; i++) {
    const a = filas[i];
    const p = filas[i - 1];
    const sinMontos = a.datos_parciales || p.datos_parciales;
    a.crecimiento = {
      empresasInscriptas: a.datos_parciales || p.datos_parciales ? null : pct(a.empresas.inscriptas, p.empresas.inscriptas),
      empresasConfirmadas: pct(a.empresas.confirmadas, p.empresas.confirmadas),
      sponsors: pct(a.sponsors.cantidad, p.sponsors.cantidad),
      recaudadoTotalArs: sinMontos ? null : pct(a.recaudado.totalArs, p.recaudado.totalArs),
      egresos: sinMontos ? null : pct(a.egresos.presupuesto, p.egresos.presupuesto),
      staff: sinMontos ? null : pct(a.staff.total, p.staff.total),
      asistentes: sinMontos ? null : pct(a.asistentes, p.asistentes),
    };
  }

  const top = [...porIdent.entries()]
    .filter(([, x]) => x.ediciones.size > 0 || x.aporte > 0)
    .map(([k, x]) => ({
      clave: k,
      nombre: nombrePorIdent.get(k)?.nombre ?? "",
      ediciones: x.ediciones.size,
      anios: [...x.anios].sort((a, b) => a - b),
      vecesSponsor: x.sponsor,
      aporteArs: r2(x.aporte),
    }));
  const topAsistencia = [...top]
    .filter((x) => x.ediciones > 0)
    .sort((a, b) => b.ediciones - a.ediciones || b.aporteArs - a.aporteArs || a.nombre.localeCompare(b.nombre))
    .slice(0, 25);
  const topAporte = [...top]
    .filter((x) => x.aporteArs > 0)
    .sort((a, b) => b.aporteArs - a.aporteArs || b.ediciones - a.ediciones || a.nombre.localeCompare(b.nombre))
    .slice(0, 25);

  return {
    ediciones: filas,
    topAsistencia,
    topAporte,
    empresasDistintas: new Set([...porIdent.entries()].filter(([, x]) => x.ediciones.size > 0).map(([k]) => k)).size,
    notas: [
      "Empresas que fueron = confirmación «Aceptado». Nuevas / recurrentes: si ya había participado en una edición anterior (misma empresa copiada o mismo nombre).",
      "Sponsors = empresas con ingresos cargados (o marcadas como sponsor en el sitio público, en las ediciones históricas).",
      "Recaudado = ingresos comprometidos. Total en pesos = ARS + USD × la cotización de cada edición (la fijada en la edición o, si no tiene, la actual).",
      "Balance = cobrado (ARS + USD convertido, estado Pago) − presupuesto de egresos.",
    ],
  };
};

export type Comparativo = ReturnType<typeof calcularComparativo>;
