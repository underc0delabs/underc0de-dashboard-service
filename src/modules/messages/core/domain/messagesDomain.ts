import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { bbcodeToPlainText, decodeEntities, replacePairs } from "../../../forumBrowse/core/domain/forumText.js";

/**
 * Lógica pura de los mensajes privados (PMs del foro SMF) que se ven desde la app.
 * Sin base de datos: todo lo que llega de afuera se valida acá.
 */

export const MESSAGE_MAX_LENGTH = 5000;
export const PREVIEW_MAX_LENGTH = 120;
export const THREAD_PAGE_SIZE = 30;
export const CONVERSATIONS_PAGE_SIZE = 20;
export const CONVERSATIONS_MAX_PAGE = 50;
export const DEFAULT_PM_SUBJECT = "Mensaje desde la app de Underc0de";
/** SMF corta el asunto en 100 caracteres (api-foro también). */
export const SUBJECT_MAX_LENGTH = 100;

const invalidMember = (message = "Miembro del foro inválido") =>
  new CodedError(ERROR_CODES.MSG_INVALID_MEMBER, message, 400);

/** Entero positivo estricto (como apiPositiveInt de api-foro): "12", 12. Nada de "12abc", 1.5, "-1". */
export const parsePositiveInt = (raw: unknown): number | null => {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0 && raw <= 2147483647 ? raw : null;
  }
  if (typeof raw !== "string" || !/^[0-9]{1,10}$/.test(raw)) return null;
  const n = Number(raw);
  return n > 0 && n <= 2147483647 ? n : null;
};

/** :forumMemberId de la ruta. Lanza 400 si no es un id válido o si es uno mismo. */
export const parseForumMemberId = (raw: unknown, selfMemberId: number): number => {
  const id = parsePositiveInt(raw);
  if (id === null) throw invalidMember();
  if (id === selfMemberId) throw invalidMember("No podés escribirte a vos mismo");
  return id;
};

/** ?before=<pmId> (opcional). */
export const parseBefore = (raw: unknown): number | null => {
  if (raw == null || raw === "") return null;
  const id = parsePositiveInt(raw);
  if (id === null) throw invalidMember("Parámetro before inválido");
  return id;
};

/** ?page= de la lista de conversaciones (1..50; cualquier otra cosa → 1). */
export const parseConversationsPage = (raw: unknown): number => {
  const n = parsePositiveInt(typeof raw === "string" || typeof raw === "number" ? raw : "");
  if (n === null) return 1;
  return Math.min(n, CONVERSATIONS_MAX_PAGE);
};

/**
 * Controles C0/C1 (menos \n), marcas bidi y de ancho cero: con ellas se puede
 * disfrazar un texto (p. ej. invertir un link) o romper el renderer.
 */
const CONTROL_CHARS =
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩﻿]/g;

/**
 * Valida el cuerpo de POST /messages/with/:id. Normaliza saltos (\r\n → \n), quita
 * caracteres de control (salvo \n) y exige 1–5000 caracteres (code points) después
 * de limpiar. Devuelve el texto limpio; el escape HTML lo hace api-foro (como SMF).
 */
export const validateMessageBody = (raw: unknown): string => {
  if (typeof raw !== "string") {
    throw new CodedError(ERROR_CODES.MSG_INVALID_BODY, "El mensaje debe ser texto", 400);
  }
  // Tope antes de procesar: no se recorre un body gigante.
  if (raw.length > MESSAGE_MAX_LENGTH * 4) {
    throw new CodedError(ERROR_CODES.MSG_INVALID_BODY, `El mensaje admite hasta ${MESSAGE_MAX_LENGTH} caracteres`, 400);
  }
  const clean = raw.replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, "").trim();
  const length = Array.from(clean).length;
  if (length === 0) {
    throw new CodedError(ERROR_CODES.MSG_INVALID_BODY, "El mensaje no puede estar vacío", 400);
  }
  if (length > MESSAGE_MAX_LENGTH) {
    throw new CodedError(ERROR_CODES.MSG_INVALID_BODY, `El mensaje admite hasta ${MESSAGE_MAX_LENGTH} caracteres`, 400);
  }
  return clean;
};

/** Texto plano de un PM (BBCode y entidades fuera), en una línea y con tope de largo. */
export const messagePreview = (rawBody: unknown, max = PREVIEW_MAX_LENGTH): string => {
  const input = typeof rawBody === "string" ? rawBody.slice(0, 20_000) : "";
  // Las citas no son lo nuevo del mensaje: fuera de la vista previa.
  const withoutQuotes = replacePairs(input, /\[quote(?:[= ][^\]\n]{0,500})?\]/gi, () => "quote", () => " ");
  const plain = bbcodeToPlainText(withoutQuotes, 20_000)
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(plain);
  if (chars.length <= max) return plain;
  return `${chars.slice(0, max - 1).join("").trimEnd()}…`;
};

/**
 * Asunto del PM: "Re: <asunto del último PM de la conversación>" o el asunto por
 * defecto. El asunto de la base viene con entidades (htmlspecialchars de SMF): se
 * decodifica para mandarlo en texto plano (api-foro lo vuelve a escapar).
 */
export const buildReplySubject = (lastSubjectRaw: unknown): string => {
  const plain =
    typeof lastSubjectRaw === "string"
      ? decodeEntities(lastSubjectRaw).replace(CONTROL_CHARS, "").replace(/\s+/g, " ").trim()
      : "";
  if (!plain) return DEFAULT_PM_SUBJECT;
  const base = plain.replace(/^(re:\s*)+/i, "").trim();
  if (!base) return DEFAULT_PM_SUBJECT;
  return Array.from(`Re: ${base}`).slice(0, SUBJECT_MAX_LENGTH).join("");
};

/** Una fila por PM y por "otro" miembro (salen de la base del foro). */
export interface PmIndexRow {
  pmId: number;
  /** El otro miembro de la conversación (remitente si lo recibí, destinatario si lo mandé). */
  otherMemberId: number;
  fromMe: boolean;
  /** Solo en recibidos: todavía no lo leí. */
  unread: boolean;
}

export interface ConversationSummary {
  otherMemberId: number;
  lastPmId: number;
  unread: number;
}

/**
 * Agrupa los PMs por el otro miembro: último PM (id más alto) y no leídos (solo los
 * recibidos). Ordena por el último PM, más nuevo primero. Ignora ids inválidos y
 * PMs a uno mismo; un mismo PM repetido (varias filas) cuenta una sola vez.
 */
export const groupConversations = (rows: PmIndexRow[], selfMemberId: number): ConversationSummary[] => {
  const byOther = new Map<number, ConversationSummary>();
  const seen = new Set<string>();
  for (const row of rows) {
    const other = Number(row.otherMemberId);
    const pmId = Number(row.pmId);
    if (!Number.isSafeInteger(other) || other <= 0 || other === selfMemberId) continue;
    if (!Number.isSafeInteger(pmId) || pmId <= 0) continue;
    const key = `${other}:${pmId}:${row.fromMe ? 1 : 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const current = byOther.get(other) ?? { otherMemberId: other, lastPmId: 0, unread: 0 };
    if (pmId > current.lastPmId) current.lastPmId = pmId;
    if (!row.fromMe && row.unread) current.unread += 1;
    byOther.set(other, current);
  }
  return [...byOther.values()].sort((a, b) => b.lastPmId - a.lastPmId);
};

/** Página de conversaciones (1-based) con hasMore. */
export const pageConversations = <T>(items: T[], page: number, size = CONVERSATIONS_PAGE_SIZE) => {
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), hasMore: items.length > start + size };
};

/** Fecha ISO a partir de segundos Unix (msgtime de SMF). */
export const isoFromUnix = (seconds: unknown): string | null => {
  const n = Math.floor(Number(seconds));
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
};
