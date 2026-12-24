import { randomBytes } from "node:crypto";
import { intelConfig } from "../core/config.js";
import { phpJsonEncode } from "../core/phpJson.js";
import { mbSub } from "../core/validar.js";
import { http_, type HttpResultado } from "./http.js";

/**
 * Cliente del servidor MCP del foro (plugin de SMF): create_topic, edit_post, update_board,
 * set_topic_state. Solo lo usan las acciones de un admin desde el panel (publicar un borrador
 * aprobado, aplicar o deshacer un cambio aprobado). Port de intel_foro_mcp() (intel/publicar.php).
 *
 * Nunca lanza: devuelve { ok, datos } o { ok: false, mensaje, incierto }. `incierto` = no sabemos
 * si el foro llegó a hacer el cambio (sin respuesta o 5xx sin JSON): quien llama no debe reintentar
 * a ciegas.
 */
export type ForoMcpResultado = { ok: true; datos: any; incierto: false } | { ok: false; mensaje: string; incierto: boolean };

/** Tope total del pedido (CURLOPT_TIMEOUT del PHP). */
export const FORO_MCP_TIMEOUT_MS = 40_000;
export const FORO_MCP_PROTOCOLO = "2025-06-18";

const esArrayPhp = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null;

/** Convierte la respuesta HTTP del MCP del foro en resultado (parte pura, testeable). */
export const foroMcpInterpretar = (r: Pick<HttpResultado, "status" | "body" | "error" | "cortado">): ForoMcpResultado => {
  if (r.status === 0 || r.cortado) {
    // No sabemos si el foro llegó a crear el tema.
    return { ok: false, mensaje: `Sin respuesta del foro: ${r.error ?? (r.cortado ? "respuesta demasiado grande" : "sin respuesta")}`, incierto: true };
  }
  let crudo = r.body;
  // Algunas implementaciones responden como SSE: se toma la línea "data:".
  const sse = /^data:\s*(\{.*\})\s*$/m.exec(crudo);
  if (sse) crudo = sse[1];
  let j: unknown = null;
  try {
    j = JSON.parse(crudo);
  } catch {
    j = null;
  }
  if (r.status >= 500 && !esArrayPhp(j)) {
    return { ok: false, mensaje: `El foro respondió HTTP ${r.status}`, incierto: true };
  }
  const err: any = esArrayPhp(j) ? (j as any).error : undefined;
  if (!esArrayPhp(j) || (err !== undefined && err !== null)) {
    const msg = esArrayPhp(err) && err.message != null ? String(err.message) : `HTTP ${r.status}`;
    return { ok: false, mensaje: `El foro rechazó el pedido: ${mbSub(msg, 0, 300)}`, incierto: false };
  }
  const res: any = esArrayPhp((j as any).result) ? (j as any).result : {};
  let texto = "";
  for (const c of Array.isArray(res.content) ? res.content : esArrayPhp(res.content) ? Object.values(res.content) : []) {
    if (esArrayPhp(c) && (c as any).type === "text") texto += String((c as any).text ?? "");
  }
  if (res.isError) {
    return { ok: false, mensaje: `El foro devolvió un error: ${mbSub(texto, 0, 300)}`, incierto: false };
  }
  let datos: unknown = res.structuredContent ?? null;
  if (datos === null) {
    try {
      datos = JSON.parse(texto);
    } catch {
      datos = null;
    }
  }
  if (datos === null || datos === undefined) datos = { texto };
  return { ok: true, datos, incierto: false };
};

/** Llama a una herramienta del MCP del foro. */
export const foroMcp = async (herramienta: string, args: Record<string, unknown>): Promise<ForoMcpResultado> => {
  const key = intelConfig.foroMcpKey();
  const cuerpo = {
    jsonrpc: "2.0",
    id: randomBytes(6).toString("hex"),
    method: "tools/call",
    params: { name: herramienta, arguments: args },
  };
  const r = await http_.pedir(intelConfig.foroMcpUrl(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": FORO_MCP_PROTOCOLO,
      Authorization: `Bearer ${key}`,
      "X-Api-Key": key,
    },
    body: JSON.stringify(cuerpo),
    // http_.pedir tiene un solo tope (total y de inactividad); el PHP además cortaba la conexión a los 8 s.
    timeoutMs: FORO_MCP_TIMEOUT_MS,
    maxBytes: 16 * 1024 * 1024,
    permitirHttp: intelConfig.permitirHttp(),
  });
  return foroMcpInterpretar(r);
};

/** Extrae el id de tema de la respuesta de create_topic (formato del plugin del foro). */
export const extraerTopicId = (datos: unknown): number | null => {
  const plano =
    typeof datos === "object" && datos !== null
      ? phpJsonEncode(datos)
      : datos === null || datos === undefined || datos === false
        ? ""
        : datos === true
          ? "1"
          : String(datos);
  for (const re of [/"(?:topic_id|id_topic|topic)"\s*:\s*"?(\d+)/, /topic=(\d+)/, /"id"\s*:\s*(\d+)/]) {
    const m = re.exec(plano);
    if (m) return parseInt(m[1], 10);
  }
  return null;
};
