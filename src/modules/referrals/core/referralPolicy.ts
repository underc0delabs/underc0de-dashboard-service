import { randomInt } from "node:crypto";

/** Sin 0/O/1/I/L para que el código se pueda dictar o tipear sin errores. */
export const REFERRAL_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const REFERRAL_CODE_LENGTH = 8;

export const generateReferralCode = (
  randomIntFn: (min: number, max: number) => number = randomInt,
): string => {
  let code = "";
  for (let i = 0; i < REFERRAL_CODE_LENGTH; i += 1) {
    code += REFERRAL_CODE_ALPHABET[randomIntFn(0, REFERRAL_CODE_ALPHABET.length)];
  }
  return code;
};

/**
 * Normaliza lo que tipea o manda el usuario: sin espacios ni guiones y en
 * mayúsculas. Devuelve null si no parece un código válido.
 */
export const normalizeReferralCode = (raw: unknown): string | null => {
  if (typeof raw !== "string") {
    return null;
  }
  const code = raw.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{6,32}$/.test(code) ? code : null;
};

/**
 * Canal por el que llegó la invitación (qué tarjeta o link se compartió). Lista
 * cerrada: lo manda el cliente y se guarda/muestra, así que nunca texto libre.
 */
export const REFERRAL_CHANNELS = [
  "credential",
  "badge",
  "level",
  "profile",
  "invite",
  "raffle",
  "challenge",
] as const;
export type ReferralChannel = (typeof REFERRAL_CHANNELS)[number];

export const normalizeReferralChannel = (raw: unknown): ReferralChannel | null => {
  if (typeof raw !== "string") {
    return null;
  }
  const value = raw.trim().toLowerCase();
  return (REFERRAL_CHANNELS as readonly string[]).includes(value)
    ? (value as ReferralChannel)
    : null;
};

export type ReferralRejection =
  | "invalid_code"
  | "unknown_code"
  | "self_referral"
  | "already_referred"
  | "inviter_inactive"
  | "invitee_not_new"
  | "inviter_daily_limit";

/**
 * Tope de invitados por invitador en 24 h. El foro no verifica el email al
 * registrar, así que crear cuentas falsas es barato: el tope corta la inflación
 * masiva del contador (las chances extra ya tienen su propio tope por sorteo).
 */
export const DEFAULT_MAX_REFERRALS_PER_INVITER_PER_DAY = 10;

export const getMaxReferralsPerInviterPerDay = (
  env: Record<string, string | undefined> = process.env,
): number => {
  const parsed = Number.parseInt(String(env.REFERRAL_MAX_PER_INVITER_PER_DAY ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1000
    ? parsed
    : DEFAULT_MAX_REFERRALS_PER_INVITER_PER_DAY;
};

/** Una cuenta solo puede registrar invitador si se creó hace poco (alta nueva). */
export const MAX_INVITEE_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;

export type ReferralCandidate = {
  code: string | null;
  inviter: { id: number; status: boolean } | null;
  invitee: { id: number; createdAt: Date | string | null };
  inviteeAlreadyReferred: boolean;
  /** Invitados que ya sumó el invitador en las últimas 24 h. */
  inviterReferralsLastDay?: number;
  maxReferralsPerDay?: number;
  nowMs?: number;
};

/** true si la cuenta todavía puede cargar un código (se creó hace menos de 24 h). */
export const isWithinInviteeWindow = (
  createdAt: Date | string | null | undefined,
  nowMs: number = Date.now(),
): boolean => {
  const createdMs = createdAt == null ? Number.NaN : new Date(createdAt).getTime();
  return (
    Number.isFinite(createdMs) &&
    nowMs - createdMs <= MAX_INVITEE_ACCOUNT_AGE_MS &&
    // Una fecha en el futuro no es una cuenta "nueva": es un dato roto.
    createdMs <= nowMs + 5 * 60 * 1000
  );
};

/**
 * Anti-abuso: código válido y existente, invitador activo, no auto-referirse,
 * un solo invitador por cuenta, solo cuentas nuevas y tope diario por invitador.
 */
export const evaluateReferral = (
  candidate: ReferralCandidate,
): { ok: true } | { ok: false; reason: ReferralRejection } => {
  if (!candidate.code) {
    return { ok: false, reason: "invalid_code" };
  }
  if (!candidate.inviter) {
    return { ok: false, reason: "unknown_code" };
  }
  if (candidate.inviter.id === candidate.invitee.id) {
    return { ok: false, reason: "self_referral" };
  }
  if (!candidate.inviter.status) {
    return { ok: false, reason: "inviter_inactive" };
  }
  if (candidate.inviteeAlreadyReferred) {
    return { ok: false, reason: "already_referred" };
  }
  const nowMs = candidate.nowMs ?? Date.now();
  if (!isWithinInviteeWindow(candidate.invitee.createdAt, nowMs)) {
    return { ok: false, reason: "invitee_not_new" };
  }
  const maxPerDay = candidate.maxReferralsPerDay ?? DEFAULT_MAX_REFERRALS_PER_INVITER_PER_DAY;
  if ((candidate.inviterReferralsLastDay ?? 0) >= maxPerDay) {
    return { ok: false, reason: "inviter_daily_limit" };
  }
  return { ok: true };
};
