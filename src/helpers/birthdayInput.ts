import { CodedError, ERROR_CODES } from "./errorCodes.js";

/**
 * Fecha de nacimiento que llega de la app o del panel.
 *
 * El parseBirthday viejo devolvía `new Date()` (hoy) si el texto no era una
 * fecha: un pedido con basura guardaba "nació hoy". Acá una fecha inválida es
 * un error (o null en el alta), nunca un valor inventado.
 */

/** Rango de edad que acepta la app (la credencial es para personas reales). */
export const BIRTHDAY_MIN_AGE = 10;
export const BIRTHDAY_MAX_AGE = 100;

export type BirthdayRange = { minAge: number; maxAge: number };

/** El panel corrige datos viejos: solo exige una fecha real, no futura y desde 1900. */
export const ADMIN_BIRTHDAY_RANGE: BirthdayRange = { minAge: 0, maxAge: 126 };
export const APP_BIRTHDAY_RANGE: BirthdayRange = {
  minAge: BIRTHDAY_MIN_AGE,
  maxAge: BIRTHDAY_MAX_AGE,
};

const localDate = (y: number, m: number, d: number): Date | null => {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(y, m - 1, d);
  // 31/02 no es 03/03: si JS "corrige" la fecha, no existía.
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return date;
};

/**
 * dd/MM/yyyy (lo que manda la app), YYYY-MM-DD o ISO completo (panel).
 * Devuelve null si no es una fecha real. La fecha sin hora queda a la
 * medianoche del servidor, como hacía parseBirthday.
 */
export const parseBirthdayStrict = (input: unknown): Date | null => {
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input;
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!text || text.length > 40) return null;
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (dmy) return localDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (ymd) return localDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/.test(text)) {
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
};

/** Años cumplidos en `now` (por fecha calendario, no por milisegundos). */
export const ageOn = (birthday: Date, now: Date): number => {
  let age = now.getFullYear() - birthday.getFullYear();
  const beforeBirthday =
    now.getMonth() < birthday.getMonth() ||
    (now.getMonth() === birthday.getMonth() && now.getDate() < birthday.getDate());
  if (beforeBirthday) age -= 1;
  return age;
};

export type BirthdayCheck =
  | { ok: true; date: Date }
  | { ok: false; reason: "invalid" | "out_of_range" };

export const checkBirthday = (
  input: unknown,
  range: BirthdayRange = APP_BIRTHDAY_RANGE,
  now: Date = new Date()
): BirthdayCheck => {
  const date = parseBirthdayStrict(input);
  if (!date) return { ok: false, reason: "invalid" };
  if (date.getTime() > now.getTime()) return { ok: false, reason: "out_of_range" };
  const age = ageOn(date, now);
  if (age < range.minAge || age > range.maxAge) return { ok: false, reason: "out_of_range" };
  return { ok: true, date };
};

/** Para editar el perfil: una fecha mala es un 400 con código, sin guardar nada. */
export const requireValidBirthday = (
  input: unknown,
  range: BirthdayRange = APP_BIRTHDAY_RANGE,
  now: Date = new Date()
): Date => {
  const result = checkBirthday(input, range, now);
  if (result.ok) return result.date;
  throw new CodedError(
    ERROR_CODES.USR_INVALID_BIRTHDAY,
    result.reason === "invalid"
      ? "La fecha de nacimiento no es válida."
      : `La fecha de nacimiento tiene que corresponder a una edad entre ${range.minAge} y ${range.maxAge} años.`,
    400,
    "InvalidBirthdayError"
  );
};

/** "" o null: el cliente no mandó fecha (no se toca la guardada). */
export const isBlankBirthday = (input: unknown): boolean =>
  input == null || (typeof input === "string" && input.trim() === "");
