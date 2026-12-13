import { Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireAdminRole, requireAdminRoleOrSelf } from "../../../../middlewares/RequireAdminRole.js";
import { requireDashboardUser } from "../../../../middlewares/RequireDashboardUser.js";
import { getAdminUserControllers } from "../controllers/controllersProvider.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { clientIp } from "../../../../middlewares/clientIp.js";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";

const getAdminUserRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = getJwtValidator(dependencyManager);
  const { save, edit, remove, get, getById, login, getUsersMetrics } =
    getAdminUserControllers(dependencyManager);
  const userRouter = Router();
  const path = "admin-users";

  userRouter.post(
    `/${path}/login`,
    createSimpleWindowRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 30,
      code: ERROR_CODES.AUTH_RATE_LIMITED,
      key: (req) => `admin-login-ip:${clientIp(req)}`,
    }),
    login,
  );
  userRouter.post(`/${path}`, [jwtValidator, requireAdminRole], save);
  userRouter.get(`/${path}`, [jwtValidator, requireAdminRole], get);
  userRouter.get(`/${path}/:id`, [jwtValidator, requireAdminRoleOrSelf], getById);
  userRouter.patch(`/${path}/:id`, [jwtValidator, requireAdminRoleOrSelf], edit);
  userRouter.delete(`/${path}/:id`, [jwtValidator, requireAdminRole], remove);
  userRouter.post(`/${path}/users-metrics`, [jwtValidator, requireDashboardUser], getUsersMetrics);

  return userRouter;
};
const getJwtValidator = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve("jwtValidator") as IJwtValidator;
};

export default getAdminUserRoutes;
