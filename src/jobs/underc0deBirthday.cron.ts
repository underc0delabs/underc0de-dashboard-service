import cron from "node-cron";
import type { DependencyManager } from "../dependencyManager.js";
import type { INotificationDispatcher } from "../modules/notifications/core/NotificationDispatcher.js";
import {
  argentinaDate,
  buildUnderc0deBirthdayPush,
  isUnderc0deBirthday,
} from "../modules/notifications/core/underc0deBirthday.js";

/**
 * Push "¡Feliz cumpleaños, Underc0de!" a toda la comunidad el 5 de enero a las 10:00 (Argentina).
 * Corre a cada hora de 10 a 22 ese día por si el servidor estuvo caído a las 10: el dedupeKey
 * del año hace que salga una sola vez. Se apaga con UNDERC0DE_BIRTHDAY_PUSH_DISABLED=true o
 * NOTIFICATIONS_AUTO_DISABLED=true.
 */
export const runUnderc0deBirthdayPush = async (
  dependencyManager: DependencyManager,
  now: Date = new Date(),
) => {
  if (!isUnderc0deBirthday(now)) return { sent: false as const, reason: "no-es-hoy" };
  const dispatcher = dependencyManager.resolve("notificationDispatcher") as INotificationDispatcher;
  const result = await dispatcher.dispatch(buildUnderc0deBirthdayPush(argentinaDate(now).year));
  return { sent: result.skipped !== "duplicate", ...result };
};

export function startUnderc0deBirthdayPushCron(dependencyManager: DependencyManager) {
  if (
    process.env.UNDERC0DE_BIRTHDAY_PUSH_DISABLED === "true" ||
    process.env.NOTIFICATIONS_AUTO_DISABLED === "true"
  ) {
    console.info("[UNDERC0DE BDAY] Cron deshabilitado por entorno");
    return;
  }
  let running = false;
  cron.schedule(
    "0 10-22 5 1 *",
    async () => {
      if (running) return;
      running = true;
      try {
        const r = await runUnderc0deBirthdayPush(dependencyManager);
        console.info("[UNDERC0DE BDAY]", JSON.stringify(r));
      } catch (error) {
        console.error("[UNDERC0DE BDAY] Falló", error instanceof Error ? error.message : error);
      } finally {
        running = false;
      }
    },
    { timezone: "America/Argentina/Buenos_Aires" },
  );
  console.info("[UNDERC0DE BDAY] Cron activo (5/1, 10 a 22 h Argentina)");
}
