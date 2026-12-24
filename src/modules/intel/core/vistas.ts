import { esErrorDeConfiguracion, textoError } from "./errores.js";
import { sumarDias } from "./fechas.js";

/**
 * Partes puras de las secciones de lectura de Intelligence (resumen, actividad, horarios, temas,
 * usuarios, errores, analytics, search, informes, auditoría): validación de la query, filas de
 * exportación, comparaciones, agrupaciones. Sin base ni red (se testean solas). Port de
 * intel/vistas/*.php y de partes de intel/lib.php.
 */

/* ---------- Estado de una fuente (puente / GA4 / Search Console) para el panel ---------- */

export type FuenteLike = { ok: boolean; error: string | null; cache: boolean; obtenido: string | null };

/** Lo que el panel necesita para dibujar el aviso de error (Intel.aviso) o el pie (Intel.fuente). */
export type EstadoFuente = {
  ok: boolean;
  error: string | null;
  texto: string | null;
  config: boolean;
  obtenido: string | null;
  cache: boolean;
};

export const estadoFuente = (r: FuenteLike | null | undefined): EstadoFuente => {
  if (!r) return { ok: false, error: "conexion", texto: textoError("conexion"), config: false, obtenido: null, cache: false };
  const error = r.ok ? null : String(r.error ?? "conexion");
  return {
    ok: !!r.ok,
    error,
    texto: error === null ? null : textoError(error),
    config: esErrorDeConfiguracion(error),
    obtenido: r.obtenido ?? null,
    cache: !!r.cache,
  };
};

/* ---------- Exportación (el panel arma el CSV/JSON y registra la auditoría) ---------- */

export type Exportacion = { nombre: string; filas: unknown[]; meta: unknown; formato?: "json" };

/** ?export=1 (o csv/json, como el ?export= del sistema anterior). */
export const quiereExportar = (q: Record<string, unknown>): boolean => q.export === "1" || q.export === "csv" || q.export === "json";

/* ---------- Resumen ---------- */

export const KPIS_RESUMEN: ReadonlyArray<readonly [string, string, string]> = [
  ["usuarios_nuevos", "Usuarios nuevos", "Registros en el período"],
  ["temas", "Temas nuevos", "Foros públicos, aprobados"],
  ["respuestas", "Respuestas", "Mensajes que no abren tema"],
  ["autores_activos", "Usuarios publicando", "Autores distintos con al menos 1 mensaje"],
  ["paginas_vistas", "Páginas vistas (SMF)", "Contador interno, incluye invitados y bots"],
];

/** Filas del export del resumen: indicadores del período vs. anterior + totales acumulados. */
export const resumenFilasExport = (d: { periodo?: any; anterior?: any; totales?: Record<string, unknown> }) => {
  const per = d.periodo ?? {};
  const ant = d.anterior ?? {};
  const filas: Array<{ indicador: string; periodo: unknown; anterior: unknown }> = KPIS_RESUMEN.map(([clave, etiqueta]) => ({
    indicador: etiqueta,
    periodo: per[clave] ?? null,
    anterior: ant[clave] ?? null,
  }));
  for (const [k, v] of Object.entries(d.totales ?? {})) filas.push({ indicador: `${k} (acumulado)`, periodo: v, anterior: null });
  return filas;
};

/* ---------- Actividad ---------- */

export const mesesDe = (v: unknown): 12 | 24 | 36 => (v === "24" ? 24 : v === "36" ? 36 : 12);
export const tablaActividadDe = (v: unknown): "dia" | "mes" => (v === "mes" ? "mes" : "dia");

/* ---------- Horarios ---------- */

export type MatrizHoraria = { dias: string[]; temas: number[][]; respuestas: number[][] };

export const horariosFilasExport = (d: MatrizHoraria) => {
  const filas: Array<{ dia: string; hora: number; temas: number; respuestas: number }> = [];
  d.dias.forEach((nombre, i) => {
    for (let h = 0; h < 24; h++) filas.push({ dia: nombre, hora: h, temas: d.temas[i][h], respuestas: d.respuestas[i][h] });
  });
  return filas;
};

/** Participación total: los temas pesan doble (abren conversación). */
export const participacion = (d: MatrizHoraria): number[][] =>
  d.temas.map((fila, i) => fila.map((v, h) => v * 2 + d.respuestas[i][h]));

/** Las N franjas día+hora con más actividad. Igual que intel_top_franjas(). */
export const topFranjas = (matriz: number[][], dias: string[], n = 5) => {
  const todas: Array<{ dia: string; hora: number; valor: number }> = [];
  matriz.forEach((fila, d) =>
    fila.forEach((v, hora) => {
      if (v > 0) todas.push({ dia: dias[d] ?? "", hora, valor: v });
    }),
  );
  todas.sort((a, b) => b.valor - a.valor);
  return todas.slice(0, n);
};

/** Franjas con más participación, con el detalle de temas y respuestas de cada una. */
export const franjasHorarios = (d: MatrizHoraria, n = 6) =>
  topFranjas(participacion(d), d.dias, n).map((f) => {
    const di = d.dias.indexOf(f.dia);
    return { ...f, temas: d.temas[di]?.[f.hora] ?? 0, respuestas: d.respuestas[di]?.[f.hora] ?? 0 };
  });

/** Sesiones de GA4 por dayOfWeek/hour → matriz lunes..domingo × 0..23 (GA4: 0 = domingo). */
export const ga4MatrizSesiones = (filas: Array<Record<string, unknown>>): number[][] => {
  const m = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const f of filas) {
    const dia = (Math.trunc(Number(f.dayOfWeek)) + 6) % 7;
    const hora = Math.trunc(Number(f.hour));
    if (dia >= 0 && dia < 7 && hora >= 0 && hora < 24) m[dia][hora] += Math.trunc(Number(f.sessions)) || 0;
  }
  return m;
};

/* ---------- Temas / usuarios ---------- */

export const TEMAS_ORDENES = { vistas: "Más vistos", respuestas: "Más respondidos", recientes: "Más nuevos", ultima: "Última respuesta" } as const;
export type TemasOrden = keyof typeof TEMAS_ORDENES;
export const POR_PAGINA = 25;

/** ?pag= → 1..max (= intel_pagina). */
export const paginaQuery = (v: unknown, max = 4000): number =>
  typeof v === "string" && /^\d{1,7}$/.test(v) ? Math.max(1, Math.min(max, Number(v))) : 1;

export const temasFiltros = (q: Record<string, unknown>) => {
  const orden: TemasOrden =
    typeof q.orden === "string" && Object.prototype.hasOwnProperty.call(TEMAS_ORDENES, q.orden) ? (q.orden as TemasOrden) : "vistas";
  const filtro: "creados" | "todos" = q.filtro === "todos" ? "todos" : "creados";
  const foroN = typeof q.foro === "string" && /^\d{1,7}$/.test(q.foro) ? Number(q.foro) : 0;
  const foro = foroN <= 1_000_000 ? foroN : 0;
  return { orden, filtro, foro, pagina: paginaQuery(q.pag) };
};

/** Parámetros de temas_top. La exportación trae hasta 100 filas desde la página actual. */
export const temasParams = (
  r: { desde: string; hasta: string },
  f: { orden: string; filtro: string; foro: number; pagina: number },
  exportar: boolean,
) => {
  const p: Record<string, string | number> = {
    desde: r.desde,
    hasta: r.hasta,
    orden: f.orden,
    filtro: f.filtro,
    limite: exportar ? 100 : POR_PAGINA,
    offset: (f.pagina - 1) * POR_PAGINA,
  };
  if (f.foro > 0) p.foro = f.foro;
  return p;
};

export const usuariosParams = (r: { desde: string; hasta: string }, pagina: number, exportar: boolean) => ({
  desde: r.desde,
  hasta: r.hasta,
  limite: exportar ? 100 : POR_PAGINA,
  offset: (pagina - 1) * POR_PAGINA,
});

/* ---------- Errores del foro ---------- */

export const tipoErrorDe = (v: unknown): string => (typeof v === "string" && /^[a-z_]{1,30}$/.test(v) ? v : "");

/** Picos: días por encima de media + 2 desvíos (y al menos 10 errores). Solo con 7 días o más. */
export const erroresPicos = (porDia: Array<{ fecha: string; cantidad: number }>) => {
  if (porDia.length < 7) return [];
  const vals = porDia.map((f) => Number(f.cantidad) || 0);
  const media = vals.reduce((a, b) => a + b, 0) / vals.length;
  const desv = Math.sqrt(vals.reduce((a, v) => a + (v - media) ** 2, 0) / vals.length);
  return porDia.filter((f) => f.cantidad >= 10 && f.cantidad > media + 2 * desv);
};

export type GrupoError = {
  tipo: string;
  mensaje: string;
  archivo: string | null;
  linea: number | null;
  cantidad: number;
  primero: string;
  ultimo: string;
  url: string | null;
};

/** Clave para juntar errores iguales que solo cambian en números, códigos o el usuario. */
export const erroresClave = (g: GrupoError): string => {
  let m = String(g.mensaje ?? "").replace(/\b[0-9a-f]*\d[0-9a-f]*\b/gi, "#");
  if (g.tipo === "user") m = m.replace(/ - [^ ]+$/u, " - (usuario)");
  return `${g.tipo}|${m}|${g.archivo ?? ""}|${g.linea ?? ""}`;
};

export type ErrorAgrupado = GrupoError & { patron: string; ejemplos: string[]; urls: string[] };

/** Agrupa los grupos del puente que son el mismo error (los más frecuentes y recientes primero). */
export const erroresAgrupar = (grupos: GrupoError[]): ErrorAgrupado[] => {
  const out = new Map<string, ErrorAgrupado>();
  for (const g of grupos) {
    const k = erroresClave(g);
    let a = out.get(k);
    if (!a) {
      a = { ...g, patron: k.split("|")[1], ejemplos: [], urls: [] };
      out.set(k, a);
    } else {
      a.cantidad += g.cantidad;
      a.primero = g.primero < a.primero ? g.primero : a.primero;
      a.ultimo = g.ultimo > a.ultimo ? g.ultimo : a.ultimo;
    }
    if (a.ejemplos.length < 3) a.ejemplos.push(g.mensaje);
    if (g.url && a.urls.length < 3 && !a.urls.includes(g.url)) a.urls.push(g.url);
  }
  return [...out.values()].sort((a, b) => b.cantidad - a.cantidad || (b.ultimo > a.ultimo ? 1 : b.ultimo < a.ultimo ? -1 : 0));
};

/* ---------- Google Analytics 4 ---------- */

/** Serie diaria completa del rango (los días sin filas van en 0, como el PHP). */
export const ga4SerieDiaria = (filas: Array<Record<string, any>>, desde: string, dias: number) => {
  const porFecha = new Map<string, Record<string, any>>();
  for (const f of filas) porFecha.set(String(f.fecha), f);
  const etiquetas: string[] = [];
  const sesiones: number[] = [];
  const vistas: number[] = [];
  const usuarios: number[] = [];
  for (let i = 0; i < dias; i++) {
    const k = sumarDias(desde, i);
    const f = porFecha.get(k);
    etiquetas.push(`${k.slice(8, 10)}/${k.slice(5, 7)}`);
    sesiones.push(f?.sessions ?? 0);
    vistas.push(f?.screenPageViews ?? 0);
    usuarios.push(f?.activeUsers ?? 0);
  }
  return { etiquetas, sesiones, vistas, usuarios };
};

/* ---------- Search Console ---------- */

export const GSC_VISTAS = {
  consultas: "Consultas",
  paginas: "Páginas",
  oportunidades: "Cerca del top 10",
  ctr: "Bajo CTR",
  tendencias: "Tendencias",
} as const;
export type GscVista = keyof typeof GSC_VISTAS;

export const vistaGscDe = (v: unknown): GscVista =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(GSC_VISTAS, v) ? (v as GscVista) : "consultas";

type Filas = Array<Record<string, any>>;
/** Filas de la vista elegida. Las funciones de cálculo se inyectan (viven en infrastructure/google.ts). */
export const gscFilasVista = (
  vista: GscVista,
  consultas: Filas,
  paginas: Filas,
  anteriores: Filas | null,
  fn: {
    oportunidades: (f: any[]) => Filas;
    bajoCtr: (f: any[]) => Filas;
    tendencias: (a: any[], b: any[]) => { suben: Filas; bajan: Filas };
  },
): Filas => {
  switch (vista) {
    case "paginas":
      return paginas;
    case "oportunidades":
      return fn.oportunidades(consultas);
    case "ctr":
      return fn.bajoCtr(paginas);
    case "tendencias": {
      if (!anteriores) return [];
      const t = fn.tendencias(consultas, anteriores);
      return [...t.suben, ...t.bajan];
    }
    default:
      return consultas;
  }
};

/* ---------- Informes ---------- */

export const tipoInformeDe = (v: unknown): "diario" | "semanal" | "mensual" => (v === "semanal" || v === "mensual" ? v : "diario");

/** Cantidad de alertas guardadas (TEXT con JSON) sin fallar si el JSON está roto. */
export const cantidadAlertas = (alertas: unknown): number => {
  if (Array.isArray(alertas)) return alertas.length;
  if (typeof alertas !== "string" || alertas === "") return 0;
  try {
    const a = JSON.parse(alertas);
    return Array.isArray(a) ? a.length : a && typeof a === "object" ? Object.keys(a).length : 0;
  } catch {
    return 0;
  }
};
