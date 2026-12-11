import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import type { ISubscriptionPlanRepository } from "../repository/ISubscriptionPlanRepository.js";
import { APPLE_EXPIRY_GRACE_DAYS } from "../domain/appleSubscriptionState.js";
import { recalculateUserIsPro } from "../domain/recalculateUserIsPro.js";

export interface ExpireAppleSubscriptionsResult {
  expired: number;
  usersRecalculated: number;
  failed: number;
}

export interface IExpireAppleSubscriptionsAction {
  execute: () => Promise<ExpireAppleSubscriptionsResult>;
}

const BATCH_SIZE = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Red de seguridad si las notificaciones de Apple fallan o no están configuradas: marca
 * EXPIRED las filas de Apple ACTIVE vencidas hace más de APPLE_EXPIRY_GRACE_DAYS días y
 * recalcula is_pro del dueño sobre todas sus suscripciones. Si después llega una renovación
 * (notificación o verify desde la app), la fila vuelve a ACTIVE.
 */
export const ExpireAppleSubscriptionsAction = (
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  userRepository: IUserRepository,
  options: { now?: () => number; log?: Pick<Console, "info" | "warn" | "error"> } = {},
): IExpireAppleSubscriptionsAction => ({
  execute: async () => {
    const log = options.log ?? console;
    const cutoff = new Date((options.now ?? Date.now)() - APPLE_EXPIRY_GRACE_DAYS * DAY_MS);
    const result: ExpireAppleSubscriptionsResult = { expired: 0, usersRecalculated: 0, failed: 0 };
    const seen = new Set<string>();

    for (;;) {
      const rows = await subscriptionPlanRepository.listAppleActiveExpiredBefore(cutoff, BATCH_SIZE);
      const fresh = rows.filter((r: any) => !seen.has(String(r.id)));
      if (fresh.length === 0) break;

      for (const row of fresh) {
        const id = String(row.id);
        seen.add(id);
        try {
          const affected = await subscriptionPlanRepository.markAppleExpired(id, cutoff);
          if (affected === 0) continue;
          result.expired += 1;
          if (row.userId != null) {
            const isPro = await recalculateUserIsPro(
              userRepository,
              String(row.userId),
              false,
              row.mpPreapprovalId,
            );
            result.usersRecalculated += 1;
            log.info("[APPLE EXPIRY] suscripción vencida", {
              planId: Number(id),
              userId: Number(row.userId),
              environment: row.environment ?? null,
              isPro,
            });
          }
        } catch (error: any) {
          result.failed += 1;
          log.error("[APPLE EXPIRY] falló una fila; se sigue con las demás", {
            planId: Number(id),
            message: error?.message ?? String(error),
          });
        }
      }
    }
    return result;
  },
});
