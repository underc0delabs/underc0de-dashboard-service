import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Cursor opaco de paginación: (createdAt, id) en base64url. Los createdAt del feed se
 * escriben desde JS (precisión de milisegundos), así que la ida y vuelta es exacta.
 */
export type Cursor = { createdAt: Date; id: number };

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 30;

const invalidCursor = () => new CodedError(ERROR_CODES.FEED_INVALID_CURSOR, "Cursor inválido", 400);

export const encodeCursor = (c: Cursor): string =>
  Buffer.from(JSON.stringify({ t: c.createdAt.getTime(), i: c.id }), "utf8").toString("base64url");

export const decodeCursor = (raw: unknown): Cursor | null => {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || raw.length > 100 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw invalidCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  const t = (parsed as { t?: unknown })?.t;
  const i = (parsed as { i?: unknown })?.i;
  if (
    typeof t !== "number" ||
    !Number.isSafeInteger(t) ||
    t < 0 ||
    t > 8.64e15 ||
    typeof i !== "number" ||
    !Number.isSafeInteger(i) ||
    i <= 0 ||
    i > 2147483647
  ) {
    throw invalidCursor();
  }
  return { createdAt: new Date(t), id: i };
};

export const parseLimit = (raw: unknown, def = DEFAULT_PAGE_SIZE, max = MAX_PAGE_SIZE): number => {
  if (raw === undefined || raw === null || raw === "") return def;
  if (typeof raw !== "string" || !/^[0-9]{1,3}$/.test(raw)) throw invalidCursor();
  const n = Number(raw);
  if (n < 1) throw invalidCursor();
  return Math.min(n, max);
};

/**
 * Corta la página: se piden limit + 1 filas; si sobra una, hay siguiente página y el
 * cursor apunta a la última devuelta.
 */
export const paginate = <T extends { createdAt: Date; id: number }>(
  rows: T[],
  limit: number,
): { page: T[]; nextCursor: string | null } => {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { page, nextCursor: rows.length > limit && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null };
};
