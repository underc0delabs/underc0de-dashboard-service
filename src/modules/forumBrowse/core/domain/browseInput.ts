import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Validación de entrada de /forum/boards, /forum/search, /forum/topics y
 * /forum/topics/:id. Todo lo que llega del usuario pasa por acá antes de tocar SQL.
 */

export const SEARCH_MIN_LENGTH = 3;
export const SEARCH_MAX_LENGTH = 100;
export const SEARCH_MAX_PAGE = 10;
export const LIST_MAX_PAGE = 50;
/** "Populares" se calcula sobre 30 días y se cachea: como mucho 10 páginas. */
export const POPULAR_MAX_PAGE = 10;
export const TOPIC_MAX_PAGE = 1000;
export const PAGE_SIZE = 20;

/** MyISAM: ft_min_word_len = 4; las palabras más cortas no están en el índice. */
export const FULLTEXT_MIN_WORD = 4;
/** Palabras más cortas que esto no se buscan ni en el asunto (una letra matchea todo). */
export const SUBJECT_MIN_WORD = 2;
export const MAX_TERMS = 8;
export const MAX_TERM_LENGTH = 40;

export type TopicSort = "recent" | "unanswered" | "popular";

const bad = (code: string, message: string) => new CodedError(code, message, 400);

/** Un único valor string de la query (express puede dar arrays u objetos: se rechazan). */
const single = (value: unknown, code: string, message: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw bad(code, message);
  return value;
};

const parsePositiveInt = (
  value: unknown,
  { max, code, message }: { max: number; code: string; message: string },
): number | undefined => {
  const raw = single(value, code, message);
  if (raw === undefined || raw.trim() === "") return undefined;
  const s = raw.trim();
  if (!/^[0-9]{1,9}$/.test(s)) throw bad(code, message);
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw bad(code, message);
  return n;
};

export const parsePage = (value: unknown, max: number): number =>
  parsePositiveInt(value, {
    max,
    code: ERROR_CODES.FRM_INVALID_PAGE,
    message: `La página tiene que ser un número entre 1 y ${max}`,
  }) ?? 1;

export const parseBoardId = (value: unknown): number | undefined =>
  parsePositiveInt(value, {
    max: 999_999_999,
    code: ERROR_CODES.FRM_INVALID_BOARD,
    message: "Sección inválida",
  });

export const parseTopicId = (value: unknown): number => {
  const id = parsePositiveInt(value, {
    max: 999_999_999,
    code: ERROR_CODES.FRM_INVALID_TOPIC,
    message: "Tema inválido",
  });
  if (id === undefined) throw bad(ERROR_CODES.FRM_INVALID_TOPIC, "Tema inválido");
  return id;
};

export const parseSort = (value: unknown): TopicSort => {
  const raw = single(value, ERROR_CODES.FRM_INVALID_SORT, "Orden inválido");
  if (raw === undefined || raw === "") return "recent";
  if (raw === "recent" || raw === "unanswered" || raw === "popular") return raw;
  throw bad(ERROR_CODES.FRM_INVALID_SORT, "El orden tiene que ser recent, unanswered o popular");
};

/** Texto de búsqueda: NFKC, sin controles, espacios colapsados, 3..100 caracteres. */
export const parseSearchQuery = (value: unknown): string => {
  const message = `La búsqueda tiene que tener entre ${SEARCH_MIN_LENGTH} y ${SEARCH_MAX_LENGTH} caracteres`;
  const raw = single(value, ERROR_CODES.FRM_INVALID_QUERY, message);
  if (raw === undefined) throw bad(ERROR_CODES.FRM_INVALID_QUERY, message);
  // Antes de normalizar, un tope duro para no procesar textos enormes.
  if (raw.length > SEARCH_MAX_LENGTH * 4) throw bad(ERROR_CODES.FRM_INVALID_QUERY, message);
  const q = raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const length = Array.from(q).length;
  if (length < SEARCH_MIN_LENGTH || length > SEARCH_MAX_LENGTH) {
    throw bad(ERROR_CODES.FRM_INVALID_QUERY, message);
  }
  return q;
};

/**
 * Palabras de la búsqueda: solo letras, números y guion bajo (como el parser de
 * FULLTEXT). Todo lo demás —incluidos + - < > ( ) ~ * " @ '— separa palabras, así
 * ningún operador del modo booleano llega a MySQL. Minúsculas, sin repetidas.
 */
export const searchWords = (q: string): string[] => {
  const words = q
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((w) => w.length > 0 && w.length <= MAX_TERM_LENGTH)
    .filter((w) => !/^_+$/.test(w));
  return [...new Set(words)].slice(0, MAX_TERMS);
};

/**
 * Expresión para MATCH(body) AGAINST(? IN BOOLEAN MODE): "+palabra*" por cada palabra
 * indexable (>= ft_min_word_len). null si no queda ninguna (solo se busca en asuntos).
 * Va siempre como parámetro: nunca se concatena al SQL.
 */
export const buildBooleanQuery = (words: string[]): string | null => {
  const terms = words
    .filter((w) => /^[\p{L}\p{N}_]+$/u.test(w))
    .filter((w) => Array.from(w).length >= FULLTEXT_MIN_WORD)
    .map((w) => `+${w}*`);
  return terms.length ? terms.join(" ") : null;
};

/** Palabras para el LIKE sobre el asunto (>= 2 caracteres), con % _ \ escapados. */
export const subjectLikePatterns = (words: string[]): string[] =>
  words
    .filter((w) => Array.from(w).length >= SUBJECT_MIN_WORD)
    .map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
