import { Request, Response, Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireAdmin } from "../../../../middlewares/RequireAdmin.js";
import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { GetDashboardStatsAction } from "../../core/actions/GetDashboardStatsAction.js";
import { DashboardStatsRepository } from "../repository/DashboardStatsRepository.js";

/**
 * GET /admin/dashboard/stats — métricas agregadas (solo lectura) para el panel.
 * Cache en memoria de 60 s; `?fresh=1` la saltea.
 */
const getDashboardRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const userRepository = dependencyManager.resolve("userRepository") as IUserRepository;
  const getStats = GetDashboardStatsAction(DashboardStatsRepository(), userRepository);

  const router = Router();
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
