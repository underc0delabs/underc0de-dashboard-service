import { Request, Response, Router } from "express";
import { QueryTypes } from "sequelize";
import type { DependencyManager } from "../dependencyManager.js";
import type { IJwtValidator } from "../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../middlewares/JwtOrAppKeyAuth.js";
import { createSimpleWindowRateLimiter } from "../middlewares/simpleApiRateLimiter.js";
import { clientIp } from "../middlewares/clientIp.js";
import { sequelize } from "../server/DbConnection.js";

/**
 * GET /api/v1/pro/whatsapp-group: link de invitación al grupo de WhatsApp PRO.
 *
 * El link vive acá (env PRO_WHATSAPP_GROUP_URL), no en la app, para que no se
 * pueda sacar del APK: solo se entrega a cuentas PRO activas. El resto recibe
 * 403 UC-PRO-403 y la app muestra el modal para hacerse PRO.
 */
export const isWhatsappInviteUrl = (value: string | undefined): value is string =>
  typeof value === "string" && /^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9]{10,40}(\?[A-Za-z0-9=&_.-]*)?$/.test(value.trim());

export const ProWhatsappGroupRoute = (dependencyManager: DependencyManager) => {
  const router = Router();
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const ipLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 30,
    key: (req) => `${clientIp(req)}|pro-whatsapp-group`,
  });

  router.get("/pro/whatsapp-group", ipLimiter, jwtOrAppKeyAuth(jwtValidator), async (req: Request, res: Response) => {
    const userId = Number((req as { auth?: { id?: unknown } }).auth?.id);
    const url = process.env.PRO_WHATSAPP_GROUP_URL?.trim();
    try {
      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(401).json({ status: 401, success: false, msg: "Sesión inválida", code: "UC-AUTH-001" });
      }
      const [row] = await sequelize.query<{ is_pro: boolean }>(
        'SELECT is_pro FROM "Users" WHERE id = :id AND status = true LIMIT 1',
        { replacements: { id: userId }, type: QueryTypes.SELECT },
      );
      if (!row?.is_pro) {
        return res.status(403).json({ status: 403, success: false, msg: "El grupo es solo para miembros PRO", code: "UC-PRO-403" });
      }
      if (!isWhatsappInviteUrl(url)) {
        return res.status(503).json({ status: 503, success: false, msg: "Grupo no disponible", code: "UC-PRO-503" });
      }
      res.set("Cache-Control", "private, no-store");
      return res.status(200).json({ status: 200, success: true, msg: "Grupo PRO", result: { url } });
    } catch (error) {
      console.warn("[pro-whatsapp-group] error:", error instanceof Error ? error.message : error);
      return res.status(503).json({ status: 503, success: false, msg: "Grupo no disponible", code: "UC-PRO-503" });
    }
  });
  return router;
};
