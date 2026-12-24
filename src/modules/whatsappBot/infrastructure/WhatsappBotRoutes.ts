import { Request, Response, Router } from "express";
import { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireDashboardUser } from "../../../middlewares/RequireDashboardUser.js";
import { cronSecretMatches } from "../../../middlewares/cronSecret.js";
import { WhatsappBotStore } from "./WhatsappBotStore.js";
import { dailyUptime, uptimePct } from "../core/uptime.js";

/**
 * Estadísticas del bot de WhatsApp (UnderB0t, corre en una Raspberry).
 *
 * POST /whatsapp-bot/report — el bot manda su resumen cada 5 min.
 *   Header X-Bot-Secret = WHATSAPP_BOT_SECRET. Sin la variable, se rechaza todo.
 * GET /admin/whatsapp-bot/stats — último resumen + disponibilidad (cualquier usuario del panel).
 *   `stale` es true si no llegan reportes hace más de 15 min (bot o Raspberry caídos).
 */
const MAX_BODY_CHARS = 90_000;
const STALE_MS = 15 * 60_000;

const getWhatsappBotRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const router = Router();

  router.post("/whatsapp-bot/report", (req: Request, res: Response) => {
    if (!cronSecretMatches(req.header("x-bot-secret"), process.env.WHATSAPP_BOT_SECRET)) {
      return res.status(401).json({ status: 401, success: false, msg: "No autorizado", result: null });
    }
    try {
      const body = req.body;
      if (!body || typeof body !== "object" || body.version !== 1) {
        return res.status(400).json({ status: 400, success: false, msg: "Reporte inválido", result: null });
      }
      if (JSON.stringify(body).length > MAX_BODY_CHARS) {
        return res.status(413).json({ status: 413, success: false, msg: "Reporte demasiado grande", result: null });
      }
      WhatsappBotStore.record(body, body.bot?.state === "connected");
      return SuccessResponse(res, 200, "Reporte recibido", { ok: true });
    } catch (error: any) {
      console.error("[WhatsappBot] report", error?.message ?? error);
      return ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));
    }
  });

  router.get("/admin/whatsapp-bot/stats", [jwtValidator, requireDashboardUser], (_req: Request, res: Response) => {
    try {
      const { snapshot, receivedAt, samples } = WhatsappBotStore.get();
      const now = Date.now();
      return SuccessResponse(res, 200, "Estadísticas del bot de WhatsApp", {
        snapshot,
        receivedAt,
        stale: !receivedAt || now - receivedAt > STALE_MS,
        uptime: {
          last24h: uptimePct(samples, now - 86400_000, now),
          last7d: uptimePct(samples, now - 7 * 86400_000, now),
          daily: dailyUptime(samples, now, 7),
        },
      });
    } catch (error: any) {
      console.error("[WhatsappBot] stats", error?.message ?? error);
      return ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));
    }
  });

  return router;
};

export default getWhatsappBotRoutes;
