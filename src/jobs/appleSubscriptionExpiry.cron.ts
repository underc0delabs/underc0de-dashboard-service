import cron from "node-cron";
import { DependencyManager } from "../dependencyManager.js";
import { ExpireAppleSubscriptionsAction } from "../modules/subscriptionPlan/core/actions/ExpireAppleSubscriptionsAction.js";
import type { ISubscriptionPlanRepository } from "../modules/subscriptionPlan/core/repository/ISubscriptionPlanRepository.js";
import type { IUserRepository } from "../modules/users/core/repository/IMongoUserRepository.js";

export const runAppleSubscriptionExpiry = async (dependencyManager: DependencyManager) => {
  const action = ExpireAppleSubscriptionsAction(
    dependencyManager.resolve("subscriptionPlanRepository") as ISubscriptionPlanRepository,
    dependencyManager.resolve("userRepository") as IUserRepository,
  );
  return action.execute();
};

/**
 * Vencimiento de suscripciones de Apple sin depender de las notificaciones del App Store.
 * Activo por defecto (se apaga con APPLE_EXPIRY_CRON_ENABLED=false). Horario configurable con
 * APPLE_EXPIRY_CRON (default 03:30 hora de Argentina, después del sync de Mercado Pago).
 */
export function startAppleSubscriptionExpiryCron(dependencyManager: DependencyManager) {
  if (process.env.APPLE_EXPIRY_CRON_ENABLED === "false") {
    return;
  }
  const expression = process.env.APPLE_EXPIRY_CRON?.trim() || "30 3 * * *";
  let running = false;
  cron.schedule(
    expression,
    async () => {
      if (running) return;
      running = true;
      const startedAt = Date.now();
      try {
        const result = await runAppleSubscriptionExpiry(dependencyManager);
        console.log("[APPLE EXPIRY cron] Completado", {
          durationMs: Date.now() - startedAt,
          ...result,
        });
      } catch (error) {
        console.error("[APPLE EXPIRY cron] Falló", error);
      } finally {
        running = false;
      }
    },
    { timezone: "America/Argentina/Buenos_Aires" },
  );
}
