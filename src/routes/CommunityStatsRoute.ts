import { Request, Response, Router } from "express";
import { fetchCommunityRaw } from "../helpers/forumSmfDb.js";
import { createCommunityStatsCache } from "../modules/community/communityStats.js";

/**
 * GET /api/v1/community/stats — público (son los números del pie del foro).
 * Seguridad: sin parámetros de entrada, consultas fijas de solo lectura y caché de 60 s
 * con una sola consulta en vuelo: por más pedidos que lleguen, la base del foro recibe
 * como mucho una consulta por minuto. Sin límite por IP a propósito: detrás de nginx sin
 * `trust proxy` todos los clientes comparten IP y un límite bloquearía a todos.
 * Ante un error no se exponen detalles.
 */
const getStats = createCommunityStatsCache(fetchCommunityRaw, { ttlMs: 60_000, staleMs: 15 * 60_000 });

export const CommunityStatsRoute = () => {
  const router = Router();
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
