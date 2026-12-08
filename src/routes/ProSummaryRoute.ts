import { Request, Response, Router } from "express";
import { QueryTypes } from "sequelize";
import { sequelize } from "../server/DbConnection.js";
import { createProSummaryCache } from "../modules/pro/proSummary.js";

/**
 * GET /api/v1/pro/summary — público: miembros PRO (redondeado a la decena) y precio
 * mensual, para la pantalla de suscripción.
 * Seguridad: sin parámetros de entrada, dos consultas fijas de solo lectura y caché de
 * 5 minutos con una sola consulta en vuelo, así que la base recibe como mucho una
 * consulta cada 5 minutos aunque lleguen muchos pedidos. Solo devuelve agregados.
 */
const fetchRaw = async () => {
  const [countRow] = await sequelize.query<{ total: string }>(
    'SELECT COUNT(*) AS total FROM "Users" WHERE is_pro = true AND status = true',
    { type: QueryTypes.SELECT },
  );
  const [priceRow] = await sequelize.query<{ value: string | null }>(
    `SELECT value FROM "Environments" WHERE key = 'MERCADO_PAGO_PRICE' LIMIT 1`,
    { type: QueryTypes.SELECT },
  );
  return {
    proCount: countRow?.total,
    priceRaw: priceRow?.value ?? process.env.MERCADO_PAGO_PRICE ?? null,
  };
};

const getSummary = createProSummaryCache(fetchRaw, { ttlMs: 5 * 60_000 });

export const ProSummaryRoute = () => {
  const router = Router();
  router.get("/pro/summary", async (_req: Request, res: Response) => {
    try {
      const summary = await getSummary();
      res.set("Cache-Control", "public, max-age=300");
      return res.status(200).json({ status: 200, success: true, msg: "Resumen PRO", result: summary });
    } catch (error) {
      console.warn("[pro-summary] no disponible:", error instanceof Error ? error.message : error);
      return res.status(503).json({ status: 503, success: false, msg: "Resumen no disponible", code: "UC-PRO-503" });
    }
  });
  return router;
};
