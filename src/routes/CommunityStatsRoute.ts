import { Request, Response, Router } from "express";
import { fetchCommunityRaw, fetchOnlineMembersRaw } from "../helpers/forumSmfDb.js";
import { createCommunityStatsCache } from "../modules/community/communityStats.js";
import {
  ONLINE_MEMBERS_LIMIT,
  buildOnlineMembers,
  createOnlineMembersCache,
} from "../modules/community/onlineMembers.js";
import { findAppUsersByForumMembers } from "../modules/forumLink/infrastructure/forumLinkRepository.js";
import type { DependencyManager } from "../dependencyManager.js";
import type { IJwtValidator } from "../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../middlewares/JwtOrAppKeyAuth.js";
import { createSimpleWindowRateLimiter } from "../middlewares/simpleApiRateLimiter.js";
import { clientIp } from "../middlewares/clientIp.js";

/**
 * GET /api/v1/community/stats — público (son los números del pie del foro).
 * Seguridad: sin parámetros de entrada, consultas fijas de solo lectura y caché de 60 s
 * con una sola consulta en vuelo: por más pedidos que lleguen, la base del foro recibe
 * como mucho una consulta por minuto, así que no hace falta límite por IP.
 * Ante un error no se exponen detalles.
 */
const getStats = createCommunityStatsCache(fetchCommunityRaw, { ttlMs: 60_000, staleMs: 15 * 60_000 });

/**
 * Miembros conectados ahora (lista del modal). Igual para todos: una consulta al foro
 * cada 45 s como mucho, pase lo que pase. Privacidad: ver modules/community/onlineMembers.
 */
const getOnlineMembers = createOnlineMembersCache(
  async () => {
    const raw = await fetchOnlineMembersRaw(ONLINE_MEMBERS_LIMIT + 1);
    const links = await findAppUsersByForumMembers(raw.rows.map((r) => r.memberId));
    return buildOnlineMembers(raw.rows, links, { windowMinutes: raw.windowMinutes, now: new Date() });
  },
  { ttlMs: 45_000, staleMs: 10 * 60_000 },
);

const actorKey = (req: Request) => {
  const id = Number((req as { auth?: { id?: unknown } }).auth?.id);
  return Number.isSafeInteger(id) && id > 0 ? `u:${id}` : `ip:${clientIp(req)}`;
};

export const CommunityStatsRoute = (dependencyManager: DependencyManager) => {
  const router = Router();
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const onlineIpLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 60,
    key: (req) => `${clientIp(req)}|online-members-ip`,
  });
  const onlineUserLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 20,
    key: (req) => `${actorKey(req)}|online-members`,
  });

  /**
   * GET /api/v1/community/online-members — con sesión. Solo miembros que no ocultan su
   * estado; sin emails, IPs, sesiones ni qué página miran. Ante un error, sin detalles.
   */
  router.get("/community/online-members", onlineIpLimiter, jwtOrAppKeyAuth(jwtValidator), onlineUserLimiter, async (_req: Request, res: Response) => {
    try {
      const result = await getOnlineMembers();
      res.set("Cache-Control", "private, max-age=30");
      return res.status(200).json({ status: 200, success: true, msg: "Conectados ahora", result });
    } catch (error) {
      console.warn("[community-online] no disponible:", error instanceof Error ? error.message : error);
      return res.status(503).json({ status: 503, success: false, msg: "Conectados no disponibles", code: "UC-COM-503" });
    }
  });

  router.get("/community/stats", async (_req: Request, res: Response) => {
    try {
      const stats = await getStats();
      res.set("Cache-Control", "public, max-age=60");
      return res.status(200).json({ status: 200, success: true, msg: "Estadísticas de la comunidad", result: stats });
    } catch (error) {
      console.warn("[community-stats] no disponible:", error instanceof Error ? error.message : error);
      return res.status(503).json({ status: 503, success: false, msg: "Estadísticas no disponibles", code: "UC-COM-503" });
    }
  });
  return router;
};
