import type { IUserRepository } from "../../users/core/repository/IMongoUserRepository.js";
import { isProfileComplete } from "../../users/core/domain/isProfileComplete.js";
import {
  computeParticipantEntries,
  describeBonusRules,
  getRaffleBonusConfig,
  type RaffleBonusConfig,
  type RaffleBonusRule,
  type RaffleEntries,
  type RaffleEntriesInput,
  type WeightedParticipant,
} from "./raffleEntries.js";

/** Lo mínimo del repositorio de sorteos que hace falta para calcular entradas. */
export type RaffleBonusEntriesSource = {
  sumBonusEntriesByUser(raffleId: string): Promise<Map<number, number>>;
  sumUserBonusEntries(raffleId: string, userId: number): Promise<number>;
};

export type ParticipantEntriesResolver = (
  raffleId: string,
  userIds: number[],
) => Promise<WeightedParticipant[]>;

type UserLookup = Pick<IUserRepository, "getById">;

/** Mismo criterio que la validación de sorteos solo PRO (vip calculado o is_pro). */
export const isProUser = (user: unknown): boolean => {
  const profile = user as { vip?: boolean; is_pro?: boolean } | null | undefined;
  return Boolean(profile?.vip || profile?.is_pro);
};

const LOOKUP_CONCURRENCY = 20;

const loadEntriesInput = async (
  userRepository: UserLookup,
  userId: number,
  referralEntries: number,
): Promise<RaffleEntriesInput> => {
  let user: unknown = null;
  try {
    user = await userRepository.getById(String(userId));
  } catch {
    // Si falla la lectura del usuario, participa con la entrada base (no frena el sorteo).
    user = null;
  }
  return {
    profileComplete: isProfileComplete(user as Record<string, unknown> | null),
    isPro: isProUser(user),
    referralEntries,
  };
};

export const createParticipantEntriesResolver = (
  source: RaffleBonusEntriesSource,
  userRepository: UserLookup,
  config: RaffleBonusConfig = getRaffleBonusConfig(),
): ParticipantEntriesResolver => async (raffleId, userIds) => {
  const bonusByUser = await source.sumBonusEntriesByUser(raffleId);
  const pool: WeightedParticipant[] = [];
  for (let i = 0; i < userIds.length; i += LOOKUP_CONCURRENCY) {
    const chunk = userIds.slice(i, i + LOOKUP_CONCURRENCY);
    const entries = await Promise.all(
      chunk.map(async userId => {
        const input = await loadEntriesInput(
          userRepository,
          userId,
          bonusByUser.get(userId) ?? 0,
        );
        return { userId, entries: computeParticipantEntries(input, config).total };
      }),
    );
    pool.push(...entries);
  }
  return pool;
};

export type ViewerRaffleEntries = RaffleEntries & { bonuses: RaffleBonusRule[] };

/** "Tenés N chances" + cómo sumar más, para el usuario que mira el sorteo. */
export const resolveViewerEntries = async (
  source: RaffleBonusEntriesSource,
  userRepository: UserLookup,
  raffleId: string,
  userId: number,
  config: RaffleBonusConfig = getRaffleBonusConfig(),
): Promise<ViewerRaffleEntries> => {
  const referralEntries = await source.sumUserBonusEntries(raffleId, userId);
  const input = await loadEntriesInput(userRepository, userId, referralEntries);
  return {
    ...computeParticipantEntries(input, config),
    bonuses: describeBonusRules(input, config),
  };
};
