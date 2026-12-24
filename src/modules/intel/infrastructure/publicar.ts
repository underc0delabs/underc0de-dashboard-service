import { foroMcpConfigurado, intelConfig, puenteConfigurado } from "../core/config.js";
import { bbcodePeligroso } from "../core/bbcode.js";
import { phpTrim } from "../core/phpJson.js";
import { mbSub } from "../core/validar.js";
import { auditar, type IntelActor } from "./auditoria.js";
import { cacheVaciar } from "./cache.js";
import { borrador, borradorTransicion } from "./datos.js";
import { dbValue } from "./db.js";
import { extraerTopicId, foroMcp } from "./foroMcp.js";
import { puente } from "./puente.js";
import { foroInvalido } from "./redaccion.js";

/**
 * Publicación de un borrador APROBADO en el foro, a través del servidor MCP del foro
 * (create_topic, que usa el mecanismo nativo de SMF y sus permisos). Nunca SQL directo.
 * Port de intel/publicar.php.
 *
 * Garantías:
 *  - Solo admin (lo garantiza la ruta del panel), solo estado APPROVED y solo la versión aprobada.
 *  - Bloqueo atómico APPROVED → PUBLISHING: dos clics o dos pestañas no generan dos publicaciones
 *    (el segundo UPDATE no afecta filas).
 *  - Si la respuesta del foro se pierde (timeout), antes de reintentar se busca el tema por título
 *    exacto (vía puente, sin caché) para no duplicarlo.
 */

/** Busca en el foro (vía puente) un tema con este título exacto: evita duplicar al reintentar. */
export const buscarPublicado = async (titulo: string): Promise<Record<string, any> | null> => {
  // Sin caché: tiene que reflejar el estado actual del foro.
  await cacheVaciar({ endpoint: "buscar_temas" });
  // Incluye temas no aprobados todavía: la moderación del foro podría retenerlo.
  const res = await puente("buscar_temas", { q: titulo, exacto: "1", limite: 5 });
  if (!res.ok) return null;
  const buscado = phpTrim(titulo).toLowerCase();
  for (const t of Array.isArray(res.datos?.temas) ? res.datos.temas : []) {
    if (phpTrim(String(t?.titulo ?? "")).toLowerCase() === buscado) return t;
  }
  return null;
};

export const urlTema = (topicId: number): string => `${intelConfig.urlForo().replace(/\/+$/, "")}/index.php?topic=${topicId}.0`;

/** Publica un borrador aprobado. Devuelve null si salió bien o el mensaje de error. */
export const publicarBorrador = async (id: number, admin: string, actor: IntelActor): Promise<string | null> => {
  if (!foroMcpConfigurado()) return "Falta configurar INTEL_FORO_MCP_KEY (API key del MCP del foro).";
  const b = await borrador(id);
  if (!b || b.estado !== "APPROVED") return "Solo se pueden publicar borradores aprobados.";
  if (Number(b.version) !== Number(b.version_aprobada) || !b.board_id) {
    return "El borrador cambió después de aprobarlo o no tiene foro asignado: volvé a aprobarlo.";
  }
  // Defensa en profundidad: se vuelve a controlar el foro (público) y el BBCode antes de escribir.
  const foroError = await foroInvalido(Number(b.board_id));
  if (foroError) return foroError;
  const peligros = [...bbcodePeligroso(b.titulo), ...bbcodePeligroso(b.contenido)];
  if (peligros.length) return peligros.join(" ");

  // Si un intento anterior quedó incierto, primero se verifica si ya está publicado.
  const inciertos = Number(
    await dbValue(
      `SELECT COUNT(*) FROM intel_borrador_historial
        WHERE borrador_id = :id AND estado_hasta = 'FAILED' AND detalle LIKE '[incierto]%'`,
      { id },
    ),
  );
  if (inciertos > 0) {
    const ya = await buscarPublicado(String(b.titulo));
    if (ya === null && !puenteConfigurado()) {
      return "Un intento anterior quedó sin respuesta del foro y no hay conexión con el puente para verificar si se publicó. Revisalo en el foro antes de reintentar.";
    }
    if (ya) {
      // Mismo bloqueo atómico que una publicación normal: si otro pedido ya lo tomó, no se pisa.
      if (await borradorTransicion(id, "PUBLISHING", "sistema", admin, "verificación de intento previo")) {
        return "Otra publicación de este borrador ya está en curso o terminó.";
      }
      await borradorTransicion(id, "PUBLISHED", "sistema", admin, "el intento anterior sí se había publicado", {
        topic_id: ya.id_topic,
        url_publicada: ya.url,
        publicado_en: new Date(),
        error: null,
      });
      return null;
    }
  }

  // Bloqueo atómico: solo una petición puede pasar de APPROVED a PUBLISHING.
  if (await borradorTransicion(id, "PUBLISHING", "sistema", admin, "inicio de publicación")) {
    return "Otra publicación de este borrador ya está en curso o terminó.";
  }
  await auditar(actor, "publicar_inicio", `borrador ${id} v${b.version} → foro ${b.board_id}`);

  const r = await foroMcp("create_topic", {
    board_id: Number(b.board_id),
    subject: mbSub(String(b.titulo), 0, 100),
    body: String(b.contenido),
  });

  if (!r.ok) {
    const msg = (r.incierto ? "[incierto] " : "") + r.mensaje;
    await borradorTransicion(id, "FAILED", "sistema", admin, mbSub(msg, 0, 400), { error: mbSub(msg, 0, 500) });
    await auditar(actor, "publicar_error", `borrador ${id}: ${mbSub(msg, 0, 300)}`);
    return r.incierto ? "No hubo respuesta del foro. Puede que el tema se haya creado: al reintentar se verifica antes para no duplicarlo." : msg;
  }

  const topicId = extraerTopicId(r.datos);
  const url = topicId ? urlTema(topicId) : null;
  await borradorTransicion(id, "PUBLISHED", "sistema", admin, topicId ? `tema ${topicId}` : "publicado (sin id en la respuesta)", {
    topic_id: topicId,
    url_publicada: url,
    publicado_en: new Date(),
    error: null,
  });
  await auditar(actor, "publicar_ok", `borrador ${id}${topicId ? ` → tema ${topicId}` : ""}`);
  return null;
};
