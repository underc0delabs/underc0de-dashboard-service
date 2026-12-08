/**
 * Chances ("entradas") de cada participante de un sorteo.
 *
 * Todo participante tiene 1 entrada base. Suma entradas extra por:
 * - perfil completo (isProfileComplete),
 * - ser PRO,
 * - referidos (filas en RaffleBonusEntries, con tope por sorteo).
 *
 * El sorteo pondera por entradas: con 3 entradas tenés el triple de chances que
 * con 1. Los valores se configuran por variables de entorno (ver
 * parseRaffleBonusConfig y docs/SORTEOS-Y-REFERIDOS.md).
 */

export type RaffleBonusConfig = {
  /** Entradas extra por perfil completo. */
  profileCompleteEntries: number;
  /** Entradas extra por ser PRO. */
  proEntries: number;
  /** Entradas que recibe el que invita, por cada invitado y sorteo. */
  referralInviterEntries: number;
  /** Entradas que recibe el invitado al crear su cuenta, por sorteo. */
  referralInviteeEntries: number;
  /** Tope de entradas por referidos que suma un usuario en un mismo sorteo. */
  referralMaxEntriesPerRaffle: number;
  /** Estados de sorteo en los que se acreditan las entradas por referido. */
  referralRaffleStatuses: string[];
};

export const DEFAULT_RAFFLE_BONUS_CONFIG: RaffleBonusConfig = {
  profileCompleteEntries: 1,
  proEntries: 1,
  referralInviterEntries: 1,
  referralInviteeEntries: 1,
  referralMaxEntriesPerRaffle: 5,
  referralRaffleStatuses: ["published", "draft"],
};

const MAX_CONFIG_ENTRIES = 100;

const parseEntriesValue = (raw: unknown, fallback: number): number => {
  if (raw == null || String(raw).trim() === "") {
    return fallback;
  }
  const value = Number(String(raw).trim());
  if (!Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.min(Math.floor(value), MAX_CONFIG_ENTRIES);
};

const ALLOWED_REFERRAL_STATUSES = new Set(["draft", "published"]);

const parseStatuses = (raw: unknown, fallback: string[]): string[] => {
  if (raw == null || String(raw).trim() === "") {
    return fallback;
  }
  const statuses = String(raw)
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(s => ALLOWED_REFERRAL_STATUSES.has(s));
  return statuses.length > 0 ? Array.from(new Set(statuses)) : fallback;
};

export const parseRaffleBonusConfig = (
  env: Record<string, string | undefined>,
): RaffleBonusConfig => ({
  profileCompleteEntries: parseEntriesValue(
    env.RAFFLE_BONUS_PROFILE_COMPLETE,
    DEFAULT_RAFFLE_BONUS_CONFIG.profileCompleteEntries,
  ),
  proEntries: parseEntriesValue(
    env.RAFFLE_BONUS_PRO,
    DEFAULT_RAFFLE_BONUS_CONFIG.proEntries,
  ),
  referralInviterEntries: parseEntriesValue(
    env.REFERRAL_BONUS_INVITER,
    DEFAULT_RAFFLE_BONUS_CONFIG.referralInviterEntries,
  ),
  referralInviteeEntries: parseEntriesValue(
    env.REFERRAL_BONUS_INVITEE,
    DEFAULT_RAFFLE_BONUS_CONFIG.referralInviteeEntries,
  ),
  referralMaxEntriesPerRaffle: parseEntriesValue(
    env.REFERRAL_BONUS_MAX_PER_RAFFLE,
    DEFAULT_RAFFLE_BONUS_CONFIG.referralMaxEntriesPerRaffle,
  ),
  referralRaffleStatuses: parseStatuses(
    env.REFERRAL_BONUS_RAFFLE_STATUSES,
    DEFAULT_RAFFLE_BONUS_CONFIG.referralRaffleStatuses,
  ),
});

let cachedConfig: RaffleBonusConfig | null = null;

/** Config leída de process.env (una vez por proceso). */
export const getRaffleBonusConfig = (): RaffleBonusConfig => {
  if (!cachedConfig) {
    cachedConfig = parseRaffleBonusConfig(process.env);
  }
  return cachedConfig;
};

export type RaffleEntryReason = "base" | "profile_complete" | "pro" | "referral";

export type RaffleEntriesInput = {
  profileComplete: boolean;
  isPro: boolean;
  /** Suma de entradas por referidos acreditadas para este sorteo (sin tope). */
  referralEntries: number;
};

export type RaffleEntries = {
  total: number;
  breakdown: Array<{ reason: RaffleEntryReason; entries: number }>;
};

const toNonNegativeInt = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return 0;
  }
  return Math.floor(n);
};

export const computeParticipantEntries = (
  input: RaffleEntriesInput,
  config: RaffleBonusConfig,
): RaffleEntries => {
  const breakdown: RaffleEntries["breakdown"] = [{ reason: "base", entries: 1 }];

  if (input.profileComplete && config.profileCompleteEntries > 0) {
    breakdown.push({
      reason: "profile_complete",
      entries: config.profileCompleteEntries,
    });
  }
  if (input.isPro && config.proEntries > 0) {
    breakdown.push({ reason: "pro", entries: config.proEntries });
  }
  const referral = Math.min(
    toNonNegativeInt(input.referralEntries),
    config.referralMaxEntriesPerRaffle,
  );
  if (referral > 0) {
    breakdown.push({ reason: "referral", entries: referral });
  }

  return {
    total: breakdown.reduce((sum, b) => sum + b.entries, 0),
    breakdown,
  };
};

export type RaffleBonusRule = {
  reason: Exclude<RaffleEntryReason, "base">;
  /** Entradas que da esta regla (para referidos: por invitado). */
  entries: number;
  achieved: boolean;
  /** Solo referidos: entradas ya sumadas y tope. */
  current?: number;
  max?: number;
};

/** Reglas para mostrar "cómo sumar más chances" (solo las habilitadas). */
export const describeBonusRules = (
  input: RaffleEntriesInput,
  config: RaffleBonusConfig,
): RaffleBonusRule[] => {
  const rules: RaffleBonusRule[] = [];
  if (config.profileCompleteEntries > 0) {
    rules.push({
      reason: "profile_complete",
      entries: config.profileCompleteEntries,
      achieved: input.profileComplete,
    });
  }
  if (config.proEntries > 0) {
    rules.push({ reason: "pro", entries: config.proEntries, achieved: input.isPro });
  }
  if (config.referralInviterEntries > 0 && config.referralMaxEntriesPerRaffle > 0) {
    const current = Math.min(
      toNonNegativeInt(input.referralEntries),
      config.referralMaxEntriesPerRaffle,
    );
    rules.push({
      reason: "referral",
      entries: config.referralInviterEntries,
      achieved: current >= config.referralMaxEntriesPerRaffle,
      current,
      max: config.referralMaxEntriesPerRaffle,
    });
  }
  return rules;
};

export type WeightedParticipant = { userId: number; entries: number };

/** Entradas válidas para el sorteo: entero >= 1 (un participante nunca queda con 0). */
export const normalizeEntries = (entries: unknown): number => {
  const n = Number(entries);
  if (!Number.isFinite(n) || n < 1) {
    return 1;
  }
  return Math.floor(n);
};

export const totalEntries = (pool: WeightedParticipant[]): number =>
  pool.reduce((sum, p) => sum + normalizeEntries(p.entries), 0);

/**
 * Elige un ganador con probabilidad proporcional a sus entradas.
 * `randomIntFn(min, max)` devuelve un entero en [min, max) (como crypto.randomInt).
 */
export const pickWeightedUserId = (
  pool: WeightedParticipant[],
  randomIntFn: (min: number, max: number) => number,
): number => {
  if (pool.length === 0) {
    throw new Error("No participants");
  }
  const total = totalEntries(pool);
  const ticket = randomIntFn(0, total);
  if (!Number.isInteger(ticket) || ticket < 0 || ticket >= total) {
    throw new Error("Random ticket out of range");
  }
  let cumulative = 0;
  for (const participant of pool) {
    cumulative += normalizeEntries(participant.entries);
    if (ticket < cumulative) {
      return participant.userId;
    }
  }
  // Inalcanzable: ticket < total.
  return pool[pool.length - 1]!.userId;
};
