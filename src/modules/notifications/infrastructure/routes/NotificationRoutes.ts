import { NextFunction, Request, Response, Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { requireAdminRole } from "../../../../middlewares/RequireAdminRole.js";
import { requireCronOrAdmin } from "../../../../middlewares/RequireCronOrAdmin.js";
import { requireDashboardUser } from "../../../../middlewares/RequireDashboardUser.js";
import type { INotificationActions } from "../../core/inboxActions.js";
import type { INotificationTriggers } from "../../core/triggers.js";
import { NotificationControllers } from "../controllers/NotificationControllers.js";

/** Rutas de la app: un token del panel tiene ids de AdminUsers, no de Users. */
const requireAppUser = (req: Request, res: Response, next: NextFunction) => {
  const auth = (req as any).auth;
  if (!auth?.id || auth.isDashboardUser) {
    return res.status(403).json({
      status: 403,
      success: false,
      msg: "Solo disponible para usuarios de la app",
      code: ERROR_CODES.AUTH_INVALID_TOKEN,
      type: "auth",
    });
  }
  next();
};

/**
 * Debe montarse antes que las rutas de pushNotifications: GET /notifications con token
 * del panel sigue yendo al listado viejo (panel ya desplegado); con token de la app,
 * devuelve la bandeja del usuario.
 */
const getNotificationRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const auth = jwtOrAppKeyAuth(jwtValidator);
  const controllers = NotificationControllers(
    dependencyManager.resolve("notificationActions") as INotificationActions,
    dependencyManager.resolve("notificationTriggers") as INotificationTriggers,
  );
  const router = Router();

  router.get(
    "/notifications",
    auth,
    (req: Request, _res: Response, next: NextFunction) => {
      if ((req as any).auth?.isDashboardUser) return next("route");
      next();
    },
    requireAppUser,
    controllers.list,
  );
  router.post("/notifications/read-all", [auth, requireAppUser], controllers.markAllRead);
  router.post("/notifications/:id/read", [auth, requireAppUser], controllers.markRead);

  router.get(
    "/users/me/notification-preferences",
    [auth, requireAppUser],
    controllers.getPreferences,
  );
  router.put(
    "/users/me/notification-preferences",
    [auth, requireAppUser],
    controllers.updatePreferences,
  );

  router.post(
    "/admin/notifications/send",
    [jwtValidator, requireAdminRole],
    controllers.send,
  );
  router.get(
    "/admin/notifications",
    [jwtValidator, requireDashboardUser],
    controllers.history,
  );

  router.post(
    "/integrations/forum/reply-notification",
    requireCronOrAdmin(jwtValidator),
    controllers.forumReply,
  );

  return router;
};

export default getNotificationRoutes;
