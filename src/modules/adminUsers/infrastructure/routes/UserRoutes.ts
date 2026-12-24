import { Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireRoles } from "../../../../middlewares/RequireRoles.js";
import { USER_MANAGER_ROLES, type AuthRole } from "../../core/domain/adminRoles.js";
import { requireDashboardUser } from "../../../../middlewares/RequireDashboardUser.js";
import { getAdminUserControllers } from "../controllers/controllersProvider.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { clientIp } from "../../../../middlewares/clientIp.js";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";

/** Todos los roles del panel (el acceso fino a cada cuenta lo deciden las acciones). */
const ADMIN_ROLES_LOWER: readonly AuthRole[] = ["admin", "editor", "gestionadmin", "gestion", "ucday"];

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
  // Cuentas del panel: Admin administra todas; GestionAdmin solo las de gestión (lo decide cada
  // acción con el rol del token). Cada cuenta puede ver y editar la suya (nombre y contraseña).
  const managers = requireRoles(USER_MANAGER_ROLES);
  const managerOrSelf = requireRoles(ADMIN_ROLES_LOWER);
  // Cambiar la contraseña propia pide la actual: límite por cuenta para que un token robado no
  // sirva para adivinarla.
  const editLimiter = createSimpleWindowRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    code: ERROR_CODES.AUTH_RATE_LIMITED,
    key: (req) => `admin-users-edit:${String((req as any).auth?.id ?? clientIp(req))}`,
  });
  userRouter.post(`/${path}`, [jwtValidator, managers], save);
  userRouter.get(`/${path}`, [jwtValidator, managers], get);
  userRouter.get(`/${path}/:id`, [jwtValidator, managerOrSelf], getById);
  userRouter.patch(`/${path}/:id`, [jwtValidator, managerOrSelf, editLimiter], edit);
  userRouter.delete(`/${path}/:id`, [jwtValidator, managers], remove);
  userRouter.post(`/${path}/users-metrics`, [jwtValidator, requireDashboardUser], getUsersMetrics);

  return userRouter;
};
const getJwtValidator = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve("jwtValidator") as IJwtValidator;
};

export default getAdminUserRoutes;
