import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Flags del reto del día: formato `UC{...}`.
 *
 * En la base solo se guarda HMAC-SHA256(CHALLENGE_FLAG_SECRET, flagNormalizado), en hex.
 * Normalización (la misma al cargar el banco y al validar un intento):
 * - Unicode NFC (los teclados de celular a veces mandan acentos descompuestos).
 * - trim de espacios alrededor.
 * - El prefijo `UC{` es insensible a mayúsculas (`uc{`, `Uc{` → `UC{`).
 * - Si la persona escribió solo el contenido (sin llaves), se envuelve en `UC{...}`.
 * - El contenido va tal cual, salvo que el reto diga `caseInsensitive` (se pasa a minúsculas).
 */
export const FLAG_MAX_LENGTH = 200;
export const FLAG_SECRET_MIN_LENGTH = 32;

const PREFIX = /^uc\{/i;
const WRAPPED = /^UC\{([\s\S]*)\}$/;

export interface FlagOptions {
  caseInsensitive?: boolean;
}

/**
 * Devuelve el flag normalizado o null si no es usable (vacío, demasiado largo, contenido vacío).
 * El largo se controla antes y después de normalizar.
 */
export const normalizeFlag = (raw: unknown, options: FlagOptions = {}): string | null => {
  if (typeof raw !== "string") return null;
  if (raw.length > FLAG_MAX_LENGTH * 2) return null;
  let value = raw.normalize("NFC").trim();
  if (!value) return null;
  if (PREFIX.test(value)) {
    value = `UC{${value.slice(3)}`;
  } else if (!value.includes("{") && !value.includes("}")) {
    value = `UC{${value}}`;
  }
  const match = WRAPPED.exec(value);
  if (!match) return null;
  let content = match[1];
  if (!content) return null;
  if (options.caseInsensitive) content = content.toLowerCase();
  const normalized = `UC{${content}}`;
  return normalized.length > FLAG_MAX_LENGTH ? null : normalized;
};

/** HMAC-SHA256 en hex del flag YA normalizado. */
export const hashFlag = (secret: string, normalizedFlag: string): string =>
  createHmac("sha256", secret).update(normalizedFlag, "utf8").digest("hex");

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Compara en tiempo constante el intento contra el hash guardado. Siempre calcula el HMAC
 * (aunque el intento no se pueda normalizar) para que el tiempo no dependa del input.
 */
export const flagMatches = (
  secret: string,
  storedHashHex: string,
  rawAttempt: unknown,
  options: FlagOptions = {},
): boolean => {
  const normalized = normalizeFlag(rawAttempt, options);
  const candidate = Buffer.from(hashFlag(secret, normalized ?? "\u0000invalid"), "hex");
  const stored = HEX64.test(storedHashHex) ? Buffer.from(storedHashHex, "hex") : Buffer.alloc(32);
  const equal = timingSafeEqual(candidate, stored);
  return equal && normalized !== null && HEX64.test(storedHashHex);
};

/** Secreto del entorno; null si falta o es demasiado corto (el módulo responde 503). */
export const readFlagSecret = (env: NodeJS.ProcessEnv = process.env): string | null => {
  const secret = env.CHALLENGE_FLAG_SECRET?.trim();
  return secret && secret.length >= FLAG_SECRET_MIN_LENGTH ? secret : null;
};
