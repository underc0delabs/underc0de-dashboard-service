import { normalizeUploadPath } from "../../../../helpers/file-url.js";
import {
  getRaffleBonusConfig,
  type RaffleBonusConfig,
} from "../../../raffles/core/raffleEntries.js";
import { RAFFLE_BONUS_REASON } from "../../../raffles/infrastructure/models/RaffleBonusEntryModel.js";
import type { IReferralRepository } from "../../infrastructure/repository/ReferralRepository.js";
import {
  evaluateReferral,
  normalizeReferralCode,
  type ReferralRejection,
} from "../referralPolicy.js";

/** Lo que usa este módulo del repositorio de sorteos. */
export type ReferralRaffleBonusTarget = {
  listIdsByStatuses(statuses: string[]): Promise<string[]>;
  grantBonusEntries(
    rows: Array<{
      raffleId: string;
      userId: number;
      reason: string;
      entries: number;
      referralId?: string | null;
    }>,
  ): Promise<void>;
};

export type RegisterReferralResult =
  | { ok: true; referralId: string; rafflesRewarded: number }
  | { ok: false; reason: ReferralRejection };

const inviteeDisplayName = (user: {
  name?: string | null;
  lastname?: string | null;
  username?: string | null;
} | null): string => {
  const name = user?.name?.trim() ?? "";
  const lastInitial = user?.lastname?.trim()?.charAt(0) ?? "";
  if (name) {
    return lastInitial ? `${name} ${lastInitial.toUpperCase()}.` : name;
  }
  return user?.username?.trim() || "Miembro";
};

export const ReferralActions = (
  referralRepository: Pick<
    IReferralRepository,
    | "findUserById"
    | "findUserByReferralCode"
    | "ensureReferralCode"
    | "hasInviter"
    | "createReferral"
    | "countInvitees"
    | "listInvitees"
  >,
  raffleTarget: ReferralRaffleBonusTarget,
  config: RaffleBonusConfig = getRaffleBonusConfig(),
) => ({
  /** Código personal, contador e invitados del usuario. */
  async getMine(userId: number) {
    const code = await referralRepository.ensureReferralCode(userId);
    const [inviteCount, invitees] = await Promise.all([
      referralRepository.countInvitees(userId),
      referralRepository.listInvitees(userId),
    ]);
    return {
      code,
      inviteCount,
      invitees: invitees.map(row => ({
        id: row.referralId,
        userId: row.user?.id ?? null,
        displayName: inviteeDisplayName(row.user),
        username: row.user?.username ?? null,
        avatar: normalizeUploadPath(row.user?.avatar ?? null),
        joinedAt: row.joinedAt,
      })),
      rewards: {
        inviterEntries: config.referralInviterEntries,
        inviteeEntries: config.referralInviteeEntries,
        maxEntriesPerRaffle: config.referralMaxEntriesPerRaffle,
      },
    };
  },

  /**
   * Registra al invitador de una cuenta recién creada y acredita las chances
   * extra a ambos en los sorteos activos/próximos (según config).
   */
  async registerReferral(
    inviteeId: number,
    rawCode: unknown,
  ): Promise<RegisterReferralResult> {
    const code = normalizeReferralCode(rawCode);
    const [inviter, invitee, alreadyReferred] = await Promise.all([
      code ? referralRepository.findUserByReferralCode(code) : Promise.resolve(null),
      referralRepository.findUserById(inviteeId),
      referralRepository.hasInviter(inviteeId),
    ]);
    if (!invitee) {
      return { ok: false, reason: "invitee_not_new" };
    }

    const verdict = evaluateReferral({
      code,
      inviter,
      invitee,
      inviteeAlreadyReferred: alreadyReferred,
    });
    if (!verdict.ok) {
      return verdict;
    }

    const referral = await referralRepository.createReferral({
      inviterId: inviter!.id,
      inviteeId,
      code: code!,
    });
    if (!referral) {
      return { ok: false, reason: "already_referred" };
    }

    const raffleIds = await raffleTarget.listIdsByStatuses(
      config.referralRaffleStatuses,
    );
    const rows = raffleIds.flatMap(raffleId => [
      {
        raffleId,
        userId: inviter!.id,
        reason: RAFFLE_BONUS_REASON.REFERRAL_INVITER,
        entries: config.referralInviterEntries,
        referralId: referral.id,
      },
      {
        raffleId,
        userId: inviteeId,
        reason: RAFFLE_BONUS_REASON.REFERRAL_INVITEE,
        entries: config.referralInviteeEntries,
        referralId: referral.id,
      },
    ]);
    await raffleTarget.grantBonusEntries(rows.filter(r => r.entries > 0));

    return { ok: true, referralId: referral.id, rafflesRewarded: raffleIds.length };
  },
});

export type IReferralActions = ReturnType<typeof ReferralActions>;
