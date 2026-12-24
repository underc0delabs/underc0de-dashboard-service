import { createHmac, randomBytes } from "node:crypto";
import { intelConfig, puenteConfigurado } from "../core/config.js";
import { sha256 } from "../core/validar.js";
import { cacheGuardar, cacheLeer } from "./cache.js";
import { http_ } from "./http.js";

/**
 * Cliente del puente de solo lectura del foro (u0intel-bridge, https://underc0de.org/u0intel/).
 * GET firmado con HMAC-SHA256: X-U0I-Timestamp, X-U0I-Nonce, X-U0I-Signature sobre
 * "GET\n<query canónica>\n<ts>\n<nonce>". El puente además filtra por IP de origen: la IP del
 * servidor de la API tiene que estar en su lista (ips_permitidas en su config.php).
 */
export type FuenteResultado<T = any> = {
  ok: boolean;
  datos: T | null;
  error: string | null;
  cache: boolean;
  /** Momento en que se obtuvo el dato (ISO). */
  obtenido: string | null;
};

/** Igual que rawurlencode de PHP (RFC 3986). */
export const rawUrlEncode = (s: string): string =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Debe coincidir exactamente con u0i_query_canonica() del puente. */
export const queryCanonica = (params: Record<string, string>): string =>
  Object.keys(params)
    .sort()
    .map((k) => `${rawUrlEncode(k)}=${rawUrlEncode(String(params[k]))}`)
    .join("&");

export const firmaPuente = (secreto: string, query: string, ts: string, nonce: string): string =>
  createHmac("sha256", secreto).update(`GET\n${query}\n${ts}\n${nonce}`).digest("hex");

const toIso = (d: Date | string): string => (d instanceof Date ? d.toISOString() : new Date(d).toISOString());

/** Endpoints del puente que se usan (lista cerrada). */
export const PUENTE_ENDPOINTS = [
  "salud",
  "resumen",
  "actividad_dia",
  "actividad_mes",
  "actividad_hora",
  "temas_top",
  "usuarios_top",
  "foros",
  "tema",
  "buscar_temas",
  "errores",
  "en_linea",
  "fuente_tema",
  "fuente_foro",
] as const;

/**
 * Consulta un endpoint del puente (con caché en la base). Nunca lanza: devuelve el error.
 */
export const puente = async (endpoint: string, params: Record<string, unknown> = {}): Promise<FuenteResultado> => {
  if (!puenteConfigurado()) return { ok: false, datos: null, error: "no_configurado", cache: false, obtenido: null };

  const p: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p[k] = String(v);
  p.e = endpoint;
  const query = queryCanonica(p);
  const clave = sha256(query);

  // 1) Caché
  const enCache = await cacheLeer(clave);
  if (enCache) {
    try {
      const datos = JSON.parse(enCache.respuesta);
      if (datos && typeof datos === "object") {
        return { ok: true, datos, error: null, cache: true, obtenido: toIso(enCache.creado_en) };
      }
    } catch {
      // caché corrupta: se vuelve a pedir
    }
  }

  // 2) Pedido firmado
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  const firma = firmaPuente(intelConfig.puenteSecreto(), query, ts, nonce);
  const base = intelConfig.puenteUrl();
  const url = base + (base.includes("?") ? "&" : "?") + query;
  const r = await http_.pedir(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "X-U0I-Timestamp": ts,
      "X-U0I-Nonce": nonce,
      "X-U0I-Signature": firma,
      "User-Agent": "Underc0de-Intelligence/1.0",
    },
    timeoutMs: 20_000,
    maxBytes: 8 * 1024 * 1024,
    ipv4: true,
    permitirHttp: intelConfig.permitirHttp(),
  });
  if (r.status === 0 || r.cortado) {
    console.error("[intel] puente inaccesible:", r.error ?? "respuesta demasiado grande");
    return { ok: false, datos: null, error: "conexion", cache: false, obtenido: null };
  }
  let datos: any = null;
  try {
    datos = JSON.parse(r.body);
  } catch {
    datos = null;
  }
  if (r.status !== 200 || !datos || typeof datos !== "object" || !datos.ok) {
    const error =
      datos && typeof datos === "object" && typeof datos.error === "string"
        ? datos.error.replace(/[^a-z_:]/g, "")
        : `http_${r.status}`;
    return { ok: false, datos: null, error, cache: false, obtenido: null };
  }

  // 3) Guardar en caché
  await cacheGuardar(clave, endpoint, JSON.stringify(datos), endpoint === "en_linea" ? 1 : intelConfig.cacheMin());
  return { ok: true, datos, error: null, cache: false, obtenido: new Date().toISOString() };
};
