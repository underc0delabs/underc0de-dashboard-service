import { Request, Response, Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireAdmin } from "../../../../middlewares/RequireAdmin.js";
import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { GetDashboardStatsAction } from "../../core/actions/GetDashboardStatsAction.js";
import { DashboardStatsRepository } from "../repository/DashboardStatsRepository.js";
import { GetEngagementMetricsAction } from "../../core/actions/GetEngagementMetricsAction.js";
import { FeatureAdoptionRepository } from "../repository/FeatureAdoptionRepository.js";
import { EngagementMetricsRepository } from "../repository/EngagementMetricsRepository.js";

/**
 * GET /admin/dashboard/stats — métricas agregadas (solo lectura) para el panel.
 * Cache en memoria de 60 s; `?fresh=1` la saltea.
 *
 * GET /admin/dashboard/metrics — uso de la app (DAU/WAU/MAU, retención D7/D30 por cohorte
 * semanal, perfil completo, push, conversión a PRO, participación en sorteos).
 * Cache de 5 min; `?fresh=1` la saltea.
 */
const getDashboardRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const userRepository = dependencyManager.resolve("userRepository") as IUserRepository;
  const getStats = GetDashboardStatsAction(DashboardStatsRepository(), userRepository);

  const getMetrics = GetEngagementMetricsAction(
    EngagementMetricsRepository(),
    userRepository,
    FeatureAdoptionRepository()
  );

  const router = Router();
  router.get(
    "/admin/dashboard/metrics",
    [jwtValidator, requireAdmin],
    (req: Request, res: Response) => {
      const fresh = ["1", "true"].includes(String(req.query.fresh ?? ""));
      getMetrics
        .execute({ fresh })
        .then((metrics) => SuccessResponse(res, 200, "Métricas de uso", metrics))
        .catch((error) => {
          console.error("[DashboardMetrics]", error?.message ?? error);
          ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));
        });
    }
  );
  router.get(
    "/admin/dashboard/stats",
    [jwtValidator, requireAdmin],
    (req: Request, res: Response) => {
      const fresh = ["1", "true"].includes(String(req.query.fresh ?? ""));
      getStats
        .execute({ fresh })
        .then((stats) => SuccessResponse(res, 200, "Estadísticas del panel", stats))
        .catch((error) => {
          console.error("[DashboardStats]", error?.message ?? error);
          ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));
        });
    }
  );
  return router;
};

export default getDashboardRoutes;
