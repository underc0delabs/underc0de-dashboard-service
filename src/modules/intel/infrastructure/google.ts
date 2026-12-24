import { createSign } from "node:crypto";
import fs from "node:fs";
import { intelConfig } from "../core/config.js";
import { sha256 } from "../core/validar.js";
import { cacheGuardar, cacheLeer } from "./cache.js";
import { http_ } from "./http.js";
import type { FuenteResultado } from "./puente.js";

/**
 * Google Analytics 4 (Data API v1beta) y Search Console con una cuenta de servicio (JWT RS256
 * firmado con node:crypto). Solo lectura: scopes analytics.readonly y webmasters.readonly.
 * Respuestas cacheadas en intel_cache. Mismo comportamiento que intel/google.php.
 *
 * El JSON de la cuenta de servicio vive FUERA del repo y del web root (INTEL_GOOGLE_CREDENCIALES,
 * permisos 600). Nunca se devuelve ni se loguea su contenido.
 */
const SCOPE_GA4 = "https://www.googleapis.com/auth/analytics.readonly";
const SCOPE_GSC = "https://www.googleapis.com/auth/webmasters.readonly";

type Credenciales = { client_email: string; private_key: string; token_uri?: string };

export const googleCredenciales = (): Credenciales | null => {
  const ruta = intelConfig.googleCredenciales();
  if (!ruta) return null;
  try {
    const c = JSON.parse(fs.readFileSync(ruta, "utf8"));
    if (!c || c.type !== "service_account" || !c.client_email || !c.private_key) return null;
    return c;
  } catch {
    return null;
  }
};

export const ga4Configurado = (): boolean => /^\d+$/.test(intelConfig.ga4Propiedad()) && googleCredenciales() !== null;

export const gscConfigurado = (): boolean => {
  const s = intelConfig.gscSitio();
  return s !== "" && (s.startsWith("sc-domain:") || s.startsWith("https://")) && googleCredenciales() !== null;
};

const b64url = (b: Buffer | string): string =>
  Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** JWT de la cuenta de servicio para pedir un access token. */
export const googleJwt = (cred: Credenciales, scope: string, ahora: number): string => {
  const cabecera = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: cred.client_email,
      scope,
      aud: cred.token_uri ?? intelConfig.googleUrl("token"),
      iat: ahora,
      exp: ahora + 3600,
    }),
  );
  const firma = createSign("RSA-SHA256").update(`${cabecera}.${claims}`).sign(cred.private_key);
  return `${cabecera}.${claims}.${b64url(firma)}`;
};

const post = async (url: string, cuerpo: string, headers: Record<string, string>): Promise<[number, any]> => {
  const r = await http_.pedir(url, {
    method: "POST",
    body: cuerpo,
    headers,
    timeoutMs: 30_000,
    maxBytes: 16 * 1024 * 1024,
    permitirHttp: intelConfig.permitirHttp(),
  });
  if (r.status === 0) {
    console.error("[intel] Google inaccesible:", r.error);
    return [0, null];
  }
  try {
    return [r.status, JSON.parse(r.body)];
  } catch {
    return [r.status, null];
  }
};

/** Access token (cacheado 55 min en intel_cache). */
const googleToken = async (scope: string): Promise<string | null> => {
  const cred = googleCredenciales();
  if (!cred) return null;
  const clave = sha256(`token|${cred.client_email}|${scope}`);
  const c = await cacheLeer(clave);
  if (c) return c.respuesta;

  let jwt: string;
  try {
    jwt = googleJwt(cred, scope, Math.floor(Date.now() / 1000));
  } catch {
    console.error("[intel] No se pudo firmar el JWT de Google (clave privada inválida).");
    return null;
  }
  const form = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }).toString();
  const [codigo, r] = await post(intelConfig.googleUrl("token"), form, { "Content-Type": "application/x-www-form-urlencoded" });
  if (codigo !== 200 || !r?.access_token) {
    console.error(`[intel] Google rechazó el token: HTTP ${codigo} ${r?.error ?? ""}`);
    return null;
  }
  await cacheGuardar(clave, "google_token", String(r.access_token), 55);
  return String(r.access_token);
};

const fallo = (error: string): FuenteResultado => ({ ok: false, datos: null, error, cache: false, obtenido: null });

/** Consulta a una API de Google con caché. Mismo formato que puente(). */
export const googleConsulta = async (api: "ga4" | "gsc", ruta: string, cuerpo: unknown, minutosCache: number): Promise<FuenteResultado> => {
  const clave = sha256(`${api}|${ruta}|${JSON.stringify(cuerpo)}`);
  const c = await cacheLeer(clave);
  if (c) {
    try {
      return { ok: true, datos: JSON.parse(c.respuesta), error: null, cache: true, obtenido: new Date(c.creado_en).toISOString() };
    } catch {
      // se vuelve a pedir
    }
  }
  const token = await googleToken(api === "ga4" ? SCOPE_GA4 : SCOPE_GSC);
  if (!token) return fallo("google_token");

  const [codigo, r] = await post(intelConfig.googleUrl(api) + ruta, JSON.stringify(cuerpo), {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  });
  if (codigo !== 200 || !r || typeof r !== "object") {
    const estado = r?.error?.status ?? `http_${codigo}`;
    console.error(`[intel] Google ${api} respondió ${codigo}: ${r?.error?.message ?? ""}`);
    const error =
      codigo === 403
        ? "google_sin_permiso"
        : codigo === 429
          ? "google_cuota"
          : codigo === 0
            ? "google_conexion"
            : `google_${String(estado).replace(/[^A-Z_]/g, "").toLowerCase()}`;
    return fallo(error);
  }
  await cacheGuardar(clave, api, JSON.stringify(r), minutosCache);
  return { ok: true, datos: r, error: null, cache: false, obtenido: new Date().toISOString() };
};

/* ================= Google Analytics 4 (runReport) ================= */

export type Ga4Fila = Record<string, string | number | null>;

/** runReport genérico. Devuelve filas planas: [{ dim1, met1 }, …]. */
export const ga4Reporte = async (
  desde: string,
  hasta: string,
  dimensiones: string[],
  metricas: string[],
  limite = 1000,
  orden: Record<string, unknown> | null = null,
  filtro: Record<string, unknown> | null = null,
): Promise<FuenteResultado<{ filas: Ga4Fila[]; meta: Record<string, unknown> }>> => {
  if (!ga4Configurado()) return fallo("ga4_no_configurado");
  const cuerpo: Record<string, unknown> = {
    dateRanges: [{ startDate: desde, endDate: hasta }],
    dimensions: dimensiones.map((name) => ({ name })),
    metrics: metricas.map((name) => ({ name })),
    limit: limite,
    keepEmptyRows: false,
  };
  if (orden) cuerpo.orderBys = [orden];
  if (filtro) cuerpo.dimensionFilter = filtro;
  const prop = intelConfig.ga4Propiedad();
  const res = await googleConsulta("ga4", `/properties/${prop}:runReport`, cuerpo, intelConfig.cacheMin());
  if (!res.ok) return res;
  const filas: Ga4Fila[] = (res.datos?.rows ?? []).map((fila: any) => {
    const f: Ga4Fila = {};
    dimensiones.forEach((d, i) => (f[d] = fila.dimensionValues?.[i]?.value ?? null));
    metricas.forEach((m, i) => {
      const v = fila.metricValues?.[i]?.value;
      f[m] = v === undefined || v === null ? null : String(v).includes(".") ? parseFloat(v) : parseInt(v, 10);
    });
    return f;
  });
  return {
    ...res,
    datos: {
      filas,
      meta: {
        fuente: "ga4",
        propiedad: prop,
        desde,
        hasta,
        zona_horaria: res.datos?.metadata?.timeZone ?? null,
        muestreo: Array.isArray(res.datos?.metadata?.samplingMetadatas) && res.datos.metadata.samplingMetadatas.length > 0,
        filas_totales: Number(res.datos?.rowCount ?? filas.length),
      },
    },
  };
};

export const ga4Diario = async (desde: string, hasta: string) => {
  const res = await ga4Reporte(desde, hasta, ["date"], ["sessions", "screenPageViews", "activeUsers", "newUsers"], 1000, {
    dimension: { dimensionName: "date" },
  });
  if (res.ok && res.datos) {
    res.datos.filas = res.datos.filas.map(({ date, ...resto }) => {
      const d = String(date ?? "");
      return { ...resto, fecha: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` };
    });
  }
  return res;
};

export const ga4PorHora = (desde: string, hasta: string) => ga4Reporte(desde, hasta, ["dayOfWeek", "hour"], ["sessions", "screenPageViews"], 200);

export const ga4Paginas = (desde: string, hasta: string, limite = 50) =>
  ga4Reporte(desde, hasta, ["pagePath", "pageTitle"], ["screenPageViews", "sessions", "averageSessionDuration"], limite, {
    metric: { metricName: "screenPageViews" },
    desc: true,
  });

export const ga4Dimension = (dimension: string, desde: string, hasta: string, limite = 15) =>
  ga4Reporte(desde, hasta, [dimension], ["sessions", "activeUsers", "engagementRate"], limite, {
    metric: { metricName: "sessions" },
    desc: true,
  });

export const ga4Totales = (desde: string, hasta: string) =>
  ga4Reporte(desde, hasta, [], ["sessions", "screenPageViews", "activeUsers", "newUsers", "engagementRate", "averageSessionDuration", "bounceRate"], 1);

/** Tiempo real (runRealtimeReport): usuarios activos en los últimos 30 minutos. Caché de 1 minuto. */
export const ga4TiempoReal = async (dimensiones: string[], limite = 30): Promise<FuenteResultado<{ filas: Ga4Fila[]; meta: Record<string, unknown> }>> => {
  if (!ga4Configurado()) return fallo("ga4_no_configurado");
  const cuerpo: Record<string, unknown> = {
    dimensions: dimensiones.map((name) => ({ name })),
    metrics: [{ name: "activeUsers" }],
    limit: limite,
  };
  if (dimensiones.length && dimensiones[0] !== "minutesAgo") {
    cuerpo.orderBys = [{ metric: { metricName: "activeUsers" }, desc: true }];
  }
  const prop = intelConfig.ga4Propiedad();
  const res = await googleConsulta("ga4", `/properties/${prop}:runRealtimeReport`, cuerpo, 1);
  if (!res.ok) return res;
  const filas: Ga4Fila[] = (res.datos?.rows ?? []).map((fila: any) => {
    const f: Ga4Fila = {};
    dimensiones.forEach((d, i) => (f[d] = fila.dimensionValues?.[i]?.value ?? null));
    f.activeUsers = parseInt(fila.metricValues?.[0]?.value ?? "0", 10) || 0;
    return f;
  });
  return { ...res, datos: { filas, meta: { fuente: "ga4_tiempo_real", propiedad: prop, ventana: "últimos 30 minutos" } } };
};

/** Resumen en vivo: total de los últimos 30 min, serie por minuto y páginas/países principales. */
export const ga4Ahora = async (): Promise<FuenteResultado> => {
  const total = await ga4TiempoReal([], 1);
  if (!total.ok) return total;
  const porMinuto = new Array(30).fill(0);
  const [min, paginas, paises] = await Promise.all([
    ga4TiempoReal(["minutesAgo"], 30),
    ga4TiempoReal(["unifiedScreenName"], 8),
    ga4TiempoReal(["country"], 5),
  ]);
  for (const f of min.ok ? min.datos!.filas : []) {
    const m = parseInt(String(f.minutesAgo), 10);
    if (m >= 0 && m < 30) porMinuto[m] = f.activeUsers;
  }
  return {
    ...total,
    datos: {
      activos_30min: Number(total.datos?.filas[0]?.activeUsers ?? 0),
      por_minuto: porMinuto.reverse(), // del más viejo (hace 29 min) al actual
      paginas: paginas.ok ? paginas.datos!.filas : [],
      paises: paises.ok ? paises.datos!.filas : [],
      meta: { fuente: "ga4_tiempo_real", propiedad: intelConfig.ga4Propiedad() },
    },
  };
};

/* ================= Search Console (searchAnalytics.query) ================= */

export type GscFila = Record<string, any> & { clics: number; impresiones: number; ctr: number; posicion: number };

/**
 * Consulta de rendimiento. Dimensiones: query, page, country, device, date. Search Console no
 * devuelve todas las consultas (umbral de privacidad y límite de filas): es una muestra.
 */
export const gscConsulta = async (
  desde: string,
  hasta: string,
  dimensiones: string[],
  limite = 250,
  filtros: Array<Record<string, unknown>> = [],
): Promise<FuenteResultado<{ filas: GscFila[]; meta: Record<string, unknown> }>> => {
  if (!gscConfigurado()) return fallo("gsc_no_configurado");
  const cuerpo: Record<string, unknown> = {
    startDate: desde,
    endDate: hasta,
    dimensions: dimensiones,
    rowLimit: Math.min(25000, limite),
    dataState: "final",
  };
  if (filtros.length) cuerpo.dimensionFilterGroups = [{ filters: filtros }];
  const sitio = intelConfig.gscSitio();
  const res = await googleConsulta("gsc", `/sites/${encodeURIComponent(sitio)}/searchAnalytics/query`, cuerpo, 180);
  if (!res.ok) return res;
  const filas: GscFila[] = (res.datos?.rows ?? []).map((r: any) => {
    const f: Record<string, any> = {};
    dimensiones.forEach((d, i) => (f[d] = r.keys?.[i] ?? null));
    f.clics = Math.trunc(Number(r.clicks ?? 0));
    f.impresiones = Math.trunc(Number(r.impressions ?? 0));
    f.ctr = Math.round(Number(r.ctr ?? 0) * 100 * 100) / 100;
    f.posicion = Math.round(Number(r.position ?? 0) * 10) / 10;
    return f as GscFila;
  });
  return {
    ...res,
    datos: {
      filas,
      meta: {
        fuente: "search_console",
        sitio,
        desde,
        hasta,
        nota: "Search Console omite consultas poco frecuentes y aplica límites de filas: no es una lista exhaustiva. Los últimos 2-3 días suelen estar incompletos.",
      },
    },
  };
};

/** CTR orgánico de referencia aproximado por posición (estimación conservadora). */
export const ctrEsperado = (pos: number): number => (pos <= 1.5 ? 20 : pos <= 3 ? 10 : pos <= 5 ? 5 : pos <= 10 ? 2 : 0.8);

/** Páginas con muchas impresiones y CTR por debajo de la mitad del esperado para su posición. */
export const gscBajoCtr = (paginas: GscFila[], minImpresiones = 200): GscFila[] =>
  paginas
    .filter((p) => p.impresiones >= minImpresiones && p.ctr < ctrEsperado(p.posicion) / 2)
    .map((p) => ({ ...p, ctr_referencia: ctrEsperado(p.posicion) }))
    .sort((a, b) => b.impresiones - a.impresiones);

/** Consultas en posiciones 8–20 con impresiones suficientes (cerca del top 10). */
export const gscOportunidades = (consultas: GscFila[], minImpresiones = 50): GscFila[] =>
  consultas
    .filter((c) => c.posicion >= 8 && c.posicion <= 20 && c.impresiones >= minImpresiones)
    .sort((a, b) => b.impresiones - a.impresiones);

/** Cambios de clics por consulta entre dos períodos. */
export const gscTendencias = (actual: GscFila[], anterior: GscFila[], clave = "query") => {
  const ant = new Map<string, GscFila>();
  for (const f of anterior) ant.set(f[clave], f);
  const cambios = actual.map((f) => {
    const a = ant.get(f[clave]);
    return {
      [clave]: f[clave],
      clics: f.clics,
      clics_antes: a?.clics ?? 0,
      delta: f.clics - (a?.clics ?? 0),
      posicion: f.posicion,
      posicion_antes: a?.posicion ?? null,
    };
  });
  const suben = cambios.filter((c) => c.delta > 0).sort((a, b) => b.delta - a.delta);
  const bajan = cambios.filter((c) => c.delta < 0).sort((a, b) => a.delta - b.delta);
  return { suben: suben.slice(0, 20), bajan: bajan.slice(0, 20) };
};
