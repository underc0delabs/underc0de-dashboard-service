import cron from "node-cron";
import { DependencyManager } from "../dependencyManager.js";
import type { INotificationDispatcher } from "../modules/notifications/core/NotificationDispatcher.js";
import { RunProCheckoutReminderAction } from "../modules/proCheckoutReminder/core/RunProCheckoutReminderAction.js";
import { ProCheckoutReminderRepository } from "../modules/proCheckoutReminder/infrastructure/ProCheckoutReminderRepository.js";
import type { IUserRepository } from "../modules/users/core/repository/IMongoUserRepository.js";

/**
 * Recordatorio push a quien abrió el checkout de PRO (MP) y no lo terminó. Máximo 1 por usuario
 * cada 30 días; tope duro de 200 envíos por corrida. Ver modules/proCheckoutReminder.
 */
export const runProCheckoutReminder = (
  dependencyManager: DependencyManager,
  options: { dryRun?: boolean } = {}
) =>
  RunProCheckoutReminderAction(
    ProCheckoutReminderRepository(dependencyManager.resolve("userRepository") as IUserRepository),
    dependencyManager.resolve("notificationDispatcher") as INotificationDispatcher
  ).execute(options);

/**
 * Diario a las 19:00 ART (PRO_CHECKOUT_REMINDER_CRON para cambiarlo). Se apaga con
 * PRO_CHECKOUT_REMINDER_CRON_DISABLED=true o NOTIFICATIONS_AUTO_DISABLED=true.
 */
export function startProCheckoutReminderCron(dependencyManager: DependencyManager) {
  if (
    process.env.PRO_CHECKOUT_REMINDER_CRON_DISABLED === "true" ||
    process.env.NOTIFICATIONS_AUTO_DISABLED === "true"
  ) {
    console.info("[PRO REMINDER] Cron deshabilitado por entorno");
    return;
  }
  const expression = process.env.PRO_CHECKOUT_REMINDER_CRON?.trim() || "0 19 * * *";
  if (!cron.validate(expression)) {
    console.error("[PRO REMINDER] Expresión de cron inválida; no se registra", { expression });
    return;
  }
  let running = false;
  cron.schedule(
    expression,
    async () => {
      if (running) return;
      running = true;
      try {
        await runProCheckoutReminder(dependencyManager);
      } catch (error) {
        console.error("[PRO REMINDER] Falló", error instanceof Error ? error.message : error);
      } finally {
        running = false;
      }
    },
    { timezone: "America/Argentina/Buenos_Aires" }
  );
  console.info(`[PRO REMINDER] Cron activo (${expression}, hora Argentina)`);
}
