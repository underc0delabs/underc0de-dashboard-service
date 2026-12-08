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

export type ReferralRejection =
  | "invalid_code"
  | "unknown_code"
  | "self_referral"
  | "already_referred"
  | "inviter_inactive"
  | "invitee_not_new";

/** Una cuenta solo puede registrar invitador si se creó hace poco (alta nueva). */
export const MAX_INVITEE_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;

export type ReferralCandidate = {
  code: string | null;
  inviter: { id: number; status: boolean } | null;
  invitee: { id: number; createdAt: Date | string | null };
  inviteeAlreadyReferred: boolean;
  nowMs?: number;
};

/**
 * Anti-abuso básico: código válido y existente, invitador activo, no
 * auto-referirse, un solo invitador por cuenta y solo cuentas nuevas.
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
  const createdMs =
    candidate.invitee.createdAt == null
      ? Number.NaN
      : new Date(candidate.invitee.createdAt).getTime();
  const nowMs = candidate.nowMs ?? Date.now();
  if (!Number.isFinite(createdMs) || nowMs - createdMs > MAX_INVITEE_ACCOUNT_AGE_MS) {
    return { ok: false, reason: "invitee_not_new" };
  }
  return { ok: true };
};
