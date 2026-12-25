import { Request, Response, Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requirePanelAccess } from "../../../../middlewares/RequirePanelAccess.js";
import { requireDashboardUser } from "../../../../middlewares/RequireDashboardUser.js";
import { PERMISSIONS, PRESETS } from "../../core/domain/permissions.js";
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
  // Cuentas del panel: Admin administra todas; con el permiso "admins", las que no son Admin y
  // cuyos permisos tiene todos (lo decide cada acción). Cada cuenta puede ver y editar la suya
  // (nombre y contraseña). requirePanelAccess: "admins" para listar, crear y borrar; ver y editar
  // una cuenta por id lo puede pedir cualquier cuenta del panel (la acción revisa cuál).
  const managers = requirePanelAccess;
  const managerOrSelf = requirePanelAccess;
  // Cambiar la contraseña propia pide la actual: límite por cuenta para que un token robado no
  // sirva para adivinarla.
  const editLimiter = createSimpleWindowRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    code: ERROR_CODES.AUTH_RATE_LIMITED,
    key: (req) => `admin-users-edit:${String((req as any).auth?.id ?? clientIp(req))}`,
  });
  // Catálogo de permisos y plantillas (para el formulario de cuentas). Antes que /:id.
  userRouter.get(`/${path}/permisos`, [jwtValidator, managers], (_req: Request, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    res.status(200).json({ status: 200, success: true, msg: "Permisos", result: { permisos: PERMISSIONS, plantillas: PRESETS } });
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
