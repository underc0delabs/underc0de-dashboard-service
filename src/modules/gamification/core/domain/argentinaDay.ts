/**
 * Días y meses en hora de Argentina (UTC-3 fijo: Argentina no usa horario de
 * verano desde 2009). Un "día" de actividad o un "mes" del ranking empiezan a
 * las 00:00 de Buenos Aires, no a las 00:00 UTC.
 */
const ARGENTINA_OFFSET_MS = -3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^(\d{4})-(\d{2})$/;

/** "YYYY-MM-DD" del instante en hora de Argentina. */
export const toArgentinaDay = (instant: Date | number = Date.now()): string => {
  const ms = instant instanceof Date ? instant.getTime() : instant;
  return new Date(ms + ARGENTINA_OFFSET_MS).toISOString().slice(0, 10);
};

/** "YYYY-MM" del instante en hora de Argentina. */
export const toArgentinaMonth = (instant: Date | number = Date.now()): string =>
  toArgentinaDay(instant).slice(0, 7);

export const isDayString = (value: unknown): value is string =>
  typeof value === "string" &&
  DAY_PATTERN.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/** Suma (o resta) días a un "YYYY-MM-DD". */
export const addDays = (day: string, delta: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + delta * DAY_MS)
    .toISOString()
    .slice(0, 10);

/** Diferencia en días entre dos "YYYY-MM-DD" (b - a). */
export const daysBetween = (a: string, b: string): number =>
  Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS,
  );

export interface MonthRange {
  month: string;
  /** Instante UTC de las 00:00 del día 1 en Argentina. */
  start: Date;
  /** Instante UTC de las 00:00 del día 1 del mes siguiente en Argentina (exclusivo). */
  end: Date;
  firstDay: string;
  /** Primer día del mes siguiente (exclusivo). */
  nextMonthFirstDay: string;
}

/** Valida "YYYY-MM" y devuelve el rango del mes en hora de Argentina; null si es inválido. */
export const parseMonth = (value: unknown): MonthRange | null => {
  if (typeof value !== "string") return null;
  const match = MONTH_PATTERN.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11 || year < 2000 || year > 9999) {
    return null;
  }
  const startMs = Date.UTC(year, monthIndex, 1) - ARGENTINA_OFFSET_MS;
  const endMs = Date.UTC(year, monthIndex + 1, 1) - ARGENTINA_OFFSET_MS;
  const firstDay = new Date(Date.UTC(year, monthIndex, 1)).toISOString().slice(0, 10);
  const nextMonthFirstDay = new Date(Date.UTC(year, monthIndex + 1, 1))
    .toISOString()
    .slice(0, 10);
  return {
    month: `${match[1]}-${match[2]}`,
    start: new Date(startMs),
    end: new Date(endMs),
    firstDay,
    nextMonthFirstDay,
  };
};
