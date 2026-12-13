import cron from "node-cron";
import { runUploadsCleanup, type CleanupResult } from "../modules/feed/core/images/uploadsCleanup.js";
import { ImgurClient } from "../modules/feed/core/images/imgurClient.js";
import { FeedUploadsCleanupStore } from "../modules/feed/infrastructure/feedRepository.js";

/**
 * Borra de Imgur (y después de FeedUploads) las imágenes del feed que ya no usa nadie:
 * subidas y nunca publicadas en 24 h, sacadas de una publicación al editarla, o de una
 * publicación borrada. 50 por corrida; si Imgur falla, la fila queda y se reintenta.
 * Ver src/modules/feed/core/images/uploadsCleanup.ts.
 *
 * Cada hora en el minuto 17 (FEED_UPLOADS_CLEANUP_CRON para cambiarlo). Se apaga con
 * FEED_UPLOADS_CLEANUP_DISABLED=true. A mano: POST /api/v1/cron/feed-uploads-cleanup.
 */
let running = false;

export const runFeedUploadsCleanup = async (): Promise<CleanupResult | null> => {
  if (running) return null;
  running = true;
  try {
    return await runUploadsCleanup({ store: FeedUploadsCleanupStore(), imgur: ImgurClient() });
  } finally {
    running = false;
  }
};

export function startFeedUploadsCleanupCron() {
  if (process.env.FEED_UPLOADS_CLEANUP_DISABLED === "true") {
    console.info("[FEED CLEANUP] Cron deshabilitado por entorno");
    return;
  }
  const expression = process.env.FEED_UPLOADS_CLEANUP_CRON?.trim() || "17 * * * *";
  if (!cron.validate(expression)) {
    console.error("[FEED CLEANUP] Expresión de cron inválida; no se registra", { expression });
    return;
  }
  cron.schedule(
    expression,
    async () => {
      try {
        const result = await runFeedUploadsCleanup();
        if (result && (result.marked || result.processed)) {
          console.info(
            `[FEED CLEANUP] marcadas=${result.marked} procesadas=${result.processed} borradas=${result.removed} fallidas=${result.failed}`,
          );
        }
      } catch (error) {
        console.error("[FEED CLEANUP] Falló", error instanceof Error ? error.message : error);
      }
    },
    { timezone: "America/Argentina/Buenos_Aires" },
  );
  console.info(`[FEED CLEANUP] Cron activo (${expression})`);
}
