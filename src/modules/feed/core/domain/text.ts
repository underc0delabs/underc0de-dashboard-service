import { feedInvalid } from "../feedErrors.js";

/**
 * Texto que escriben los usuarios: se guarda y se devuelve como texto plano.
 * - \r\n y \r pasan a \n; se recortan los espacios de los extremos.
 * - Se rechazan los caracteres de control (C0 salvo \n, DEL, C1) y los de control de
 *   dirección (U+202A–U+202E, U+2066–U+2069), que sirven para disfrazar links o nombres.
 * - El largo se cuenta en caracteres Unicode (code points), no en unidades UTF-16.
 */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/;

export const codePointLength = (value: string): number => Array.from(value).length;

export const truncateCodePoints = (value: string, max: number): string => {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("");
};

export const sanitizeUserText = (
  raw: unknown,
  opts: { min: number; max: number; field: string },
): string => {
  if (raw === undefined || raw === null) raw = "";
  if (typeof raw !== "string") throw feedInvalid(`${opts.field} debe ser texto`);
  // Tope barato antes de normalizar (evita trabajar con textos gigantes).
  if (raw.length > opts.max * 4 + 16) throw feedInvalid(`${opts.field} supera ${opts.max} caracteres`);
  const text = raw.replace(/\r\n?/g, "\n").normalize("NFC").trim();
  if (FORBIDDEN_CHARS.test(text)) throw feedInvalid(`${opts.field} tiene caracteres no permitidos`);
  const len = codePointLength(text);
  if (len < opts.min) {
    throw feedInvalid(opts.min <= 1 ? `${opts.field} no puede estar vacío` : `${opts.field} es muy corto`);
  }
  if (len > opts.max) throw feedInvalid(`${opts.field} supera ${opts.max} caracteres`);
  return text;
};

export const POST_BODY_MAX = 1000;
export const COMMENT_BODY_MAX = 500;
export const REPORT_NOTE_MAX = 300;
export const MAX_MENTIONS = 10;
export const MAX_HASHTAGS = 20;
export const HASHTAG_MAX_LENGTH = 50;

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCT = /[.,;:!?)\]}>'"¡¿…]+$/;

/** Links http(s) del texto, en orden, sin la puntuación final pegada ("mirá https://x.com."). */
export const extractUrls = (text: string): string[] => {
  const out: string[] = [];
  for (const match of text.matchAll(URL_RE)) {
    let candidate = match[0];
    // Paréntesis balanceados: "(ver https://es.wikipedia.org/wiki/A_(b))" conserva el ")" de la URL.
    while (TRAILING_PUNCT.test(candidate)) {
      const last = candidate[candidate.length - 1];
      if (last === ")" && (candidate.match(/\(/g)?.length ?? 0) >= (candidate.match(/\)/g)?.length ?? 0)) break;
      candidate = candidate.slice(0, -1);
    }
    if (candidate.length > "https://".length) out.push(candidate);
  }
  return out;
};

export const extractFirstUrl = (text: string): string | null => extractUrls(text)[0] ?? null;

/** El texto sin links: así "#frag" o "@" dentro de una URL no cuentan como hashtag o mención. */
const withoutUrls = (text: string) => text.replace(URL_RE, " ");

const HASHTAG_RE = /(^|[^\p{L}\p{N}_&#/])#([\p{L}\p{N}_]+)/gu;
export const HASHTAG_TAG_RE = /^[\p{L}\p{N}_]{1,50}$/u;

/** Normaliza un tag (sin "#", minúsculas, NFC). null si no es válido. */
export const normalizeTag = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const tag = raw.trim().replace(/^#/, "").normalize("NFC").toLowerCase();
  return HASHTAG_TAG_RE.test(tag) ? tag : null;
};

/** Hashtags únicos en minúsculas, en orden de aparición. Los de más de 50 caracteres se ignoran. */
export const extractHashtags = (text: string): string[] => {
  const out: string[] = [];
  for (const m of withoutUrls(text).matchAll(HASHTAG_RE)) {
    const tag = normalizeTag(m[2]);
    if (!tag || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= MAX_HASHTAGS) break;
  }
  return out;
};

const MENTION_RE = /(^|[^\p{L}\p{N}_@.])@([\p{L}\p{N}_.-]{1,60})/gu;

/**
 * Candidatos a mención (@username), únicos sin distinguir mayúsculas, hasta 10. Para
 * "@juan." se prueba "juan." y "juan" (el punto puede ser el final de la oración):
 * cada candidato es la lista de formas a buscar, de la más larga a la más corta.
 */
export const extractMentionCandidates = (text: string): string[][] => {
  const out: string[][] = [];
  const seen = new Set<string>();
  for (const m of withoutUrls(text).matchAll(MENTION_RE)) {
    const full = m[2].toLowerCase();
    const trimmed = full.replace(/[.-]+$/, "");
    const forms = [full, trimmed].filter((f, i, arr) => f.length >= 2 && arr.indexOf(f) === i);
    if (!forms.length || seen.has(forms[forms.length - 1])) continue;
    forms.forEach((f) => seen.add(f));
    out.push(forms);
    if (out.length >= MAX_MENTIONS) break;
  }
  return out;
};

/**
 * Resuelve los candidatos contra los usuarios encontrados (username en minúsculas → id).
 * Gana la forma más larga que exista; se excluye a quien escribe; sin repetir usuario.
 */
export const resolveMentions = (
  candidates: string[][],
  usersByLowerName: Map<string, { userId: number; username: string }>,
  selfUserId: number,
): Array<{ userId: number; username: string }> => {
  const out: Array<{ userId: number; username: string }> = [];
  for (const forms of candidates) {
    const hit = forms.map((f) => usersByLowerName.get(f)).find(Boolean);
    if (!hit || hit.userId === selfUserId || out.some((o) => o.userId === hit.userId)) continue;
    out.push(hit);
    if (out.length >= MAX_MENTIONS) break;
  }
  return out;
};

/**
 * Handle para mencionar: el username sin espacios de los bordes y con los espacios internos
 * como "_" ("Enzo aosa" → "Enzo_aosa"). Muchos usuarios vienen del foro con espacios en
 * el nombre y "@Enzo aosa" no se puede escribir como una sola palabra. El backend resuelve
 * tanto el username exacto como este handle (el exacto gana si chocan), siempre a un id.
 * Debe coincidir con el SQL de FeedRepository (regexp_replace(btrim(username), '[[:space:]]+', '_', 'g')).
 */
export const mentionHandle = (username: string): string => username.trim().replace(/\s+/g, "_");

/** Escapa % _ y \ para usar el texto dentro de un LIKE (con ESCAPE '\'). */
export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (c) => `\\${c}`);
