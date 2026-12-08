import cron from "node-cron";
import { DependencyManager } from "../dependencyManager.js";
import type { INotificationTriggers } from "../modules/notifications/core/triggers.js";

/**
 * Avisos programados: sorteos que cierran en 24 h (raffle_closing) y eventos de mañana
 * (event_reminder). Cada aviso tiene una marca única (dedupeKey en PushNotifications),
 * así que correrlo seguido o en paralelo no duplica envíos.
 */
export const runNotificationsScan = (dependencyManager: DependencyManager) =>
  (dependencyManager.resolve("notificationTriggers") as INotificationTriggers).runScheduledScans();

export function startNotificationsCron(dependencyManager: DependencyManager) {
  if (
    process.env.NOTIFICATIONS_CRON_DISABLED === "true" ||
    process.env.NOTIFICATIONS_AUTO_DISABLED === "true"
  ) {
    console.info("[NOTIFICATIONS JOB] Deshabilitado por entorno");
    return;
  }

  let running = false;
  const execute = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runNotificationsScan(dependencyManager);
      if (result.raffleClosing || result.eventReminders) {
        console.info(
          `[NOTIFICATIONS JOB] raffle_closing=${result.raffleClosing} event_reminder=${result.eventReminders}`,
        );
      }
    } catch (error) {
      console.error("[NOTIFICATIONS JOB] Falló", error);
    } finally {
      running = false;
    }
  };

  const scheduled = cron.schedule("*/10 * * * *", execute);
  if (!scheduled) {
    console.error("[NOTIFICATIONS JOB] No se pudo registrar el cron");
    return;
  }
  console.info("[NOTIFICATIONS JOB] Cron activo (cada 10 minutos)");
}
