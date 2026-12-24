import { intelConfig } from "./config.js";

/**
 * Fechas de Intelligence: todo en días calendario 'YYYY-MM-DD' de la zona del módulo
 * (America/Argentina/Buenos_Aires). La aritmética se hace sobre fechas UTC a medianoche
 * para no depender de la zona del servidor.
 */
const DIA_MS = 86_400_000;
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 'YYYY-MM-DD' válida (rechaza 2026-02-30). */
export const esFecha = (v: unknown): v is string => {
  if (typeof v !== "string" || !FECHA_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/** Hoy en la zona del módulo. */
export const hoy = (ahora: Date = new Date(), tz = intelConfig.zonaHoraria()): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(ahora);

/** Hora local 'HH:MM:SS' en la zona del módulo. */
export const horaLocal = (ahora: Date = new Date(), tz = intelConfig.zonaHoraria()): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(ahora);

export const sumarDias = (fecha: string, dias: number): string =>
  new Date(Date.parse(`${fecha}T00:00:00Z`) + dias * DIA_MS).toISOString().slice(0, 10);

/** Días entre dos fechas (b - a). */
export const diferenciaDias = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DIA_MS);

export const primerDiaMes = (fecha: string): string => `${fecha.slice(0, 7)}-01`;
export const ultimoDiaMes = (fecha: string): string => {
  const [y, m] = fecha.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export const PRESETS: Record<string, string> = { "7": "7 días", "30": "30 días", "90": "90 días", "365": "12 meses" };

export type Rango = {
  desde: string;
  hasta: string;
  dias: number;
  preset: string;
  ant_desde: string;
  ant_hasta: string;
};

/**
 * Rango de ?desde=&hasta= o ?p= (preset en días). Por defecto, los últimos 30 días hasta hoy.
 * Calcula el período anterior de igual duración. Máximo 400 días (límite del puente).
 * Igual que intel_rango() del PHP.
 */
export const parseRango = (query: Record<string, unknown>, ahora: Date = new Date()): Rango => {
  const h = hoy(ahora);
  let preset = typeof query.p === "string" && PRESETS[query.p] ? query.p : "";
  let desde = esFecha(query.desde) ? (query.desde as string) : null;
  let hasta = esFecha(query.hasta) ? (query.hasta as string) : null;
  if (preset === "" && (!desde || !hasta)) preset = "30";
  if (preset !== "") {
    hasta = h;
    desde = sumarDias(h, -(Number(preset) - 1));
  }
  if ((hasta as string) > h) hasta = h;
  if ((desde as string) > (hasta as string)) [desde, hasta] = [hasta, desde];
  if ((desde as string) < sumarDias(hasta as string, -399)) desde = sumarDias(hasta as string, -399);
  const dias = diferenciaDias(desde as string, hasta as string) + 1;
  const antHasta = sumarDias(desde as string, -1);
  return {
    desde: desde as string,
    hasta: hasta as string,
    dias,
    preset,
    ant_desde: sumarDias(antHasta, -(dias - 1)),
    ant_hasta: antHasta,
  };
};

/** Rango de Search Console: termina 3 días antes de hoy (datos finales). Igual que intel_gsc_rango(). */
export const gscRango = (r: { hasta: string; dias: number }, ahora: Date = new Date()) => {
  const tope = sumarDias(hoy(ahora), -3);
  const hasta = r.hasta < tope ? r.hasta : tope;
  const desde = sumarDias(hasta, -(r.dias - 1));
  const antH = sumarDias(desde, -1);
  return { desde, hasta, ant_desde: sumarDias(antH, -(r.dias - 1)), ant_hasta: antH };
};

/**
 * Período de un informe: diario = ayer; semanal = los 7 días que terminan ayer;
 * mensual = el último mes calendario completo (o el mes de `hasta`).
 */
export const informePeriodo = (tipo: "diario" | "semanal" | "mensual", hasta: string | null = null, ahora: Date = new Date()) => {
  if (tipo === "mensual") {
    const ref = hasta ?? sumarDias(primerDiaMes(hoy(ahora)), -1);
    const ini = primerDiaMes(ref);
    const fin = ultimoDiaMes(ref);
    return { desde: ini, hasta: fin, dias: Number(fin.slice(8, 10)) };
  }
  const fin = hasta ?? sumarDias(hoy(ahora), -1);
  const dias = tipo === "semanal" ? 7 : 1;
  return { desde: sumarDias(fin, -(dias - 1)), hasta: fin, dias };
};

/** Rango por defecto de las herramientas MCP de Google (últimos 30 días). Lanza si es inválido. */
export const mcpRango = (a: { desde?: string; hasta?: string }, ahora: Date = new Date()) => {
  const hasta = a.hasta ?? hoy(ahora);
  const desde = a.desde ?? sumarDias(hasta, -29);
  if (desde > hasta) throw new RangeError("desde no puede ser posterior a hasta.");
  const dias = diferenciaDias(desde, hasta) + 1;
  if (dias > 400) throw new RangeError("El rango máximo es de 400 días.");
  return { desde, hasta, dias };
};
