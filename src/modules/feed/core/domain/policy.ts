import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { FeedError, feedInvalid, feedInvalidId } from "../feedErrors.js";
import { REPORT_NOTE_MAX, sanitizeUserText } from "./text.js";

export const CONTENT_STATUS = {
  VISIBLE: "visible",
  HIDDEN_AUTO: "hidden_auto",
  HIDDEN_ADMIN: "hidden_admin",
  DELETED: "deleted",
} as const;
export type ContentStatus = (typeof CONTENT_STATUS)[keyof typeof CONTENT_STATUS];
export const CONTENT_STATUSES: readonly string[] = Object.values(CONTENT_STATUS);

/**
 * Reacciones del feed (allow-list estricta; la columna es VARCHAR(8), sin CHECK).
 * Las 4 primeras son las originales (la app 4.1.0 solo conoce esas e ignora el resto);
 * no cambiar sus claves. Las del foro (smf_u0_reactions) son otra lista y no se tocan.
 * up 👍 · fire 🔥 · wow 🤯 · ok ✅ · heart ❤️ · laugh 😂 · oh 😮 · sad 😢 · angry 😡 · clap 👏
 */
export const REACTIONS = ["up", "fire", "wow", "ok", "heart", "laugh", "oh", "sad", "angry", "clap"] as const;
export type Reaction = (typeof REACTIONS)[number];
export const isReaction = (raw: unknown): raw is Reaction =>
  typeof raw === "string" && (REACTIONS as readonly string[]).includes(raw);
export const emptyReactionCounts = (): Record<Reaction, number> =>
  Object.fromEntries(REACTIONS.map((r) => [r, 0])) as Record<Reaction, number>;

/** Conteos de la base solo con claves conocidas (lo desconocido se descarta, nunca se refleja). */
export const reactionCountsView = (raw: Record<string, number> | undefined): Record<Reaction, number> => {
  const out = emptyReactionCounts();
  for (const r of REACTIONS) {
    const n = raw?.[r];
    if (typeof n === "number" && Number.isSafeInteger(n) && n > 0) out[r] = n;
  }
  return out;
};

export const REPORT_REASONS = ["spam", "abuso", "ilegal", "malware", "otro"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_TARGETS = ["post", "comment"] as const;
export type ReportTarget = (typeof REPORT_TARGETS)[number];
export const REPORT_STATUSES = ["open", "resolved", "dismissed"] as const;

/** Con esta cantidad de reportantes distintos (reportes abiertos) el contenido se oculta solo. */
export const AUTO_HIDE_REPORTERS = 3;
export const MAX_IMAGES_PER_POST = 4;
export const MAX_BAN_DAYS = 3650;

/** Id positivo de 32 bits, estricto ("12abc", "1e3" o "-1" no pasan). */
export const parseId = (raw: unknown): number => {
  const s = typeof raw === "number" ? String(raw) : raw;
  if (typeof s !== "string" || !/^[0-9]{1,10}$/.test(s)) throw feedInvalidId();
  const n = Number(s);
  if (n <= 0 || n > 2147483647) throw feedInvalidId();
  return n;
};

export const parseOptionalId = (raw: unknown): number | null =>
  raw === undefined || raw === null ? null : parseId(raw);

/** uploadIds: lista de hasta 4 ids distintos. undefined → no vino (en PATCH: conservar). */
export const parseUploadIds = (raw: unknown): number[] | undefined => {
  if (raw === undefined) return undefined;
  if (raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new FeedError(ERROR_CODES.FEED_INVALID_UPLOADS, "uploadIds debe ser una lista", 400);
  }
  if (raw.length > MAX_IMAGES_PER_POST) {
    throw new FeedError(ERROR_CODES.FEED_INVALID_UPLOADS, `Máximo ${MAX_IMAGES_PER_POST} imágenes`, 400);
  }
  const ids = raw.map((v) => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0 || v > 2147483647) {
      throw new FeedError(ERROR_CODES.FEED_INVALID_UPLOADS, "uploadIds inválidos", 400);
    }
    return v;
  });
  if (new Set(ids).size !== ids.length) {
    throw new FeedError(ERROR_CODES.FEED_INVALID_UPLOADS, "uploadIds repetidos", 400);
  }
  return ids;
};

export const parseReaction = (raw: unknown): Reaction => {
  if (isReaction(raw)) return raw;
  throw new FeedError(ERROR_CODES.FEED_INVALID_REACTION, `Reacción inválida (${REACTIONS.join(", ")})`, 400);
};

/** Filtro opcional de "quién reaccionó": vacío o ausente → todas. */
export const parseReactionFilter = (raw: unknown): Reaction | null =>
  raw === undefined || raw === null || raw === "" ? null : parseReaction(raw);

export type ReportInput = { targetType: ReportTarget; targetId: number; reason: ReportReason; note: string | null };

export const parseReportInput = (body: unknown): ReportInput => {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const bad = (msg: string) => new FeedError(ERROR_CODES.FEED_INVALID_REPORT, msg, 400);
  if (typeof b.targetType !== "string" || !(REPORT_TARGETS as readonly string[]).includes(b.targetType)) {
    throw bad("targetType debe ser post o comment");
  }
  if (typeof b.reason !== "string" || !(REPORT_REASONS as readonly string[]).includes(b.reason)) {
    throw bad("Motivo inválido");
  }
  let targetId: number;
  try {
    targetId = parseId(b.targetId);
  } catch {
    throw bad("targetId inválido");
  }
  let note: string | null = null;
  if (b.note !== undefined && b.note !== null && b.note !== "") {
    try {
      note = sanitizeUserText(b.note, { min: 0, max: REPORT_NOTE_MAX, field: "La nota" }) || null;
    } catch (e) {
      throw bad((e as Error).message);
    }
  }
  return { targetType: b.targetType as ReportTarget, targetId, reason: b.reason as ReportReason, note };
};

export type BanInput = { userId: number; days: number | null; reason: string };

export const parseBanInput = (body: unknown): BanInput => {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const bad = (msg: string) => new FeedError(ERROR_CODES.FEED_INVALID_BAN, msg, 400);
  let userId: number;
  try {
    userId = parseId(b.userId);
  } catch {
    throw bad("userId inválido");
  }
  let days: number | null = null;
  if (b.days !== undefined && b.days !== null) {
    if (typeof b.days !== "number" || !Number.isInteger(b.days) || b.days < 1 || b.days > MAX_BAN_DAYS) {
      throw bad(`days debe ser un entero entre 1 y ${MAX_BAN_DAYS}, o null (sin fecha)`);
    }
    days = b.days;
  }
  let reason: string;
  try {
    reason = sanitizeUserText(b.reason, { min: 1, max: 300, field: "El motivo" });
  } catch (e) {
    throw bad((e as Error).message);
  }
  return { userId, days, reason };
};

export const banUntil = (days: number | null, now: Date): Date | null =>
  days === null ? null : new Date(now.getTime() + days * 86_400_000);

/** Suspensión vigente: no levantada y sin vencer (until null = indefinida). */
export const isBanActive = (ban: { until: Date | null; liftedAt: Date | null }, now: Date): boolean =>
  !ban.liftedAt && (ban.until === null || ban.until.getTime() > now.getTime());

/**
 * ¿Lo puede ver un usuario común? Visible, autor activo y sin bloqueo entre ambos.
 * Lo oculto o borrado no lo ve nadie fuera del panel, ni siquiera su autor.
 */
export const isViewable = (
  content: { status: string; authorActive: boolean; authorUserId: number },
  viewer: { userId: number; blockedUserIds: ReadonlySet<number> },
): boolean =>
  content.status === CONTENT_STATUS.VISIBLE &&
  content.authorActive &&
  !viewer.blockedUserIds.has(content.authorUserId);

/** Al llegar a AUTO_HIDE_REPORTERS reportantes distintos con reporte abierto, lo visible se oculta. */
export const shouldAutoHide = (status: string, distinctOpenReporters: number): boolean =>
  status === CONTENT_STATUS.VISIBLE && distinctOpenReporters >= AUTO_HIDE_REPORTERS;

/**
 * uploadId de un comentario o respuesta: una sola imagen. undefined/null → sin imagen.
 * Solo números (como uploadIds de las publicaciones): "12" o 1.5 no pasan.
 */
export const parseCommentUploadId = (raw: unknown): number | null => {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw <= 0 || raw > 2147483647) {
    throw new FeedError(ERROR_CODES.FEED_INVALID_UPLOADS, "uploadId inválido", 400);
  }
  return raw;
};

/** Un comentario necesita texto o imagen. */
export const assertCommentHasContent = (body: string, hasImage: boolean): void => {
  if (!body && !hasImage) throw feedInvalid("El comentario no puede estar vacío");
};

/** Compartir un compartido comparte el original (un solo nivel). */
export const resolveShareTargetId = (target: { id: number; sharedPostId: number | null }): number =>
  target.sharedPostId ?? target.id;

/** Un compartido sin texto ni imágenes es válido; una publicación común necesita texto o imágenes. */
export const assertPostHasContent = (body: string, imageCount: number, isShare: boolean): void => {
  if (!body && imageCount === 0 && !isShare) throw feedInvalid("La publicación no puede estar vacía");
};

/** Marca "pinned" de una publicación: la global gana sobre la del perfil. */
export const pinnedMark = (p: { globalPinnedAt: Date | null; profilePinnedAt: Date | null }): "global" | "profile" | null =>
  p.globalPinnedAt ? "global" : p.profilePinnedAt ? "profile" : null;

/**
 * Primera página con fijada: la fijada va primero y no se repite más abajo. En las
 * páginas siguientes la lista ya viene sin ella (la consulta la excluye).
 */
export const withPinnedFirst = <T extends { id: number }>(pinned: T | null, items: T[], firstPage: boolean): T[] => {
  if (!pinned || !firstPage) return items;
  return [pinned, ...items.filter((i) => i.id !== pinned.id)];
};

/** Responder a una respuesta cuelga del comentario de primer nivel. */
export const resolveReplyParentId = (parent: { id: number; parentCommentId: number | null }): number =>
  parent.parentCommentId ?? parent.id;

/** Borrar un comentario: su autor o el autor de la publicación. Editar: solo su autor. */
export const canDeleteComment = (viewerId: number, comment: { authorUserId: number }, post: { authorUserId: number }) =>
  viewerId === comment.authorUserId || viewerId === post.authorUserId;

/** Anti-spam de push: 1 por (destinatario, publicación, tipo) cada 10 minutos. */
export const PUSH_THROTTLE_MS = 10 * 60_000;
export const pushThrottleBucket = (now: number): number => Math.floor(now / PUSH_THROTTLE_MS);
