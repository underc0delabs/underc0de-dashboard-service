import cron from "node-cron";
import { processEmailQueueTick } from "../modules/emailCampaigns/infrastructure/emailSender.js";

/**
 * Cola de mails de campañas: cada minuto manda hasta MAIL_RATE_PER_MINUTE (y nunca más
 * de MAIL_DAILY_LIMIT en 24 h). Sin MAIL_SENDING_ENABLED=true no hace nada.
 */
export function startEmailCampaignsCron() {
  if (process.env.EMAIL_CAMPAIGNS_CRON_DISABLED === "true") {
    console.info("[EMAIL JOB] Deshabilitado por entorno");
    return;
  }
  let running = false;
  const execute = async () => {
    if (running) return;
    running = true;
    try {
      const result = await processEmailQueueTick();
      if (result && (result.sent || result.failed || result.skipped)) {
        console.info(`[EMAIL JOB] enviados=${result.sent} fallidos=${result.failed} omitidos=${result.skipped}`);
      }
    } catch (error) {
      console.error("[EMAIL JOB] Falló", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  const scheduled = cron.schedule("* * * * *", execute);
  if (!scheduled) {
    console.error("[EMAIL JOB] No se pudo registrar el cron");
    return;
  }
  console.info(
    `[EMAIL JOB] Cron activo (cada minuto; envío ${process.env.MAIL_SENDING_ENABLED === "true" ? "HABILITADO" : "apagado"})`,
  );
}
