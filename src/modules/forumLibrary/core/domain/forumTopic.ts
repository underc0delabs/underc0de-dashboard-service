import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/** Máximo de temas guardados y de temas seguidos por usuario. */
export const FORUM_LIBRARY_MAX_ITEMS = 200;
const TITLE_MAX = 255;
const AUTHOR_MAX = 120;

export interface ForumTopicSnapshot {
  replyCount: number | null;
  viewCount: number | null;
  postedAt: string | null;
}

export interface ForumTopicInput {
  topicId: number;
  title: string;
  authorName: string | null;
  snapshot: ForumTopicSnapshot;
}

/** Tema del listado del foro ya decodificado (subject en texto, contadores en número). */
export interface ForumTopic {
  topicId: number;
  title: string;
  posterName: string | null;
  lastPosterName: string | null;
  replyCount: number;
  lastActivity: number | null;
  raw: Record<string, unknown>;
}

export class InvalidForumTopicException extends CodedError {
  constructor(message: string) {
    super(ERROR_CODES.FRM_INVALID_TOPIC, message, 400, "InvalidForumTopicException");
  }
}

export class ForumLibraryLimitException extends CodedError {
  constructor() {
    super(
      ERROR_CODES.FRM_LIMIT_REACHED,
      `Llegaste al máximo de ${FORUM_LIBRARY_MAX_ITEMS} temas`,
      409,
      "ForumLibraryLimitException",
    );
  }
}

export const parseTopicId = (raw: unknown): number => {
  const id = typeof raw === "number" ? raw : Number(String(raw ?? "").trim());
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new InvalidForumTopicException("topicId inválido");
  }
  return id;
};

const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;
const cleanLine = (value: unknown, max: number): string =>
  typeof value === "string"
    ? value.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : "";

const optionalCount = (raw: unknown): number | null => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

const optionalIsoDate = (raw: unknown): string | null => {
  if (raw === null || raw === undefined || raw === "") return null;
  const date = typeof raw === "number" ? new Date(raw < 1e12 ? raw * 1000 : raw) : new Date(String(raw));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** Body de POST /forum/saved y /forum/following. Solo se guarda una foto mínima del tema. */
export const parseForumTopicInput = (body: unknown): ForumTopicInput => {
  if (!body || typeof body !== "object") {
    throw new InvalidForumTopicException("Faltan los datos del tema");
  }
  const raw = body as Record<string, unknown>;
  const topicId = parseTopicId(raw.topicId);
  const title = cleanLine(raw.title, TITLE_MAX);
  if (!title) throw new InvalidForumTopicException("El título del tema es obligatorio");
  const snapshotRaw =
    raw.snapshot && typeof raw.snapshot === "object"
      ? (raw.snapshot as Record<string, unknown>)
      : {};
  return {
    topicId,
    title,
    authorName: cleanLine(raw.authorName, AUTHOR_MAX) || null,
    snapshot: {
      replyCount: optionalCount(snapshotRaw.replyCount ?? raw.replyCount),
      viewCount: optionalCount(snapshotRaw.viewCount ?? raw.viewCount),
      postedAt: optionalIsoDate(snapshotRaw.postedAt ?? raw.postedAt),
    },
  };
};

const ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** El foro guarda asuntos y nombres con htmlentities(). */
export const decodeForumEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code =
        entity[1].toLowerCase() === "x"
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : match;
    }
    return ENTITY_MAP[entity.toLowerCase()] ?? match;
  });

const decodeSubject = (raw: unknown): string => {
  if (typeof raw !== "string") return "";
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    return decodeForumEntities(decoded).trim();
  } catch {
    return "";
  }
};

/** Convierte un item crudo de `?action=list` del foro. Devuelve null si no tiene id. */
export const toForumTopic = (item: Record<string, unknown>): ForumTopic | null => {
  const topicId = Number(item.id_topic);
  if (!Number.isSafeInteger(topicId) || topicId <= 0) return null;
  const name = (v: unknown) =>
    typeof v === "string" && v.trim() ? decodeForumEntities(v).trim() : null;
  const time = Number(item.last_poster_time ?? item.poster_time ?? item.first_poster_time);
  return {
    topicId,
    title: decodeSubject(item.subject),
    posterName: name(item.poster_name),
    lastPosterName: name(item.last_poster_name),
    replyCount: optionalCount(item.num_replies) ?? 0,
    lastActivity: Number.isFinite(time) && time > 0 ? time : null,
    raw: item,
  };
};
