import { Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { allowOnlySelfOrAdmin } from "../../../../middlewares/AllowOnlySelfOrAdmin.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth, optionalAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { requireAdmin } from "../../../../middlewares/RequireAdmin.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { requireDashboardUser } from "../../../../middlewares/RequireDashboardUser.js";
import { getUserControllers } from "../controllers/controllersProvider.js";
import { uploadAvatarMiddleware } from "../middlewares/uploadAvatarMiddleware.js";
import { clientIp } from "../../../../middlewares/clientIp.js";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";

const getUserRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = getJwtValidator(dependencyManager);
  const authMeOrPatch = [jwtOrAppKeyAuth(jwtValidator), allowOnlySelfOrAdmin];
  const {
    save,
    edit,
    remove,
    get,
    getUsersBirthdays,
    getById,
    login,
    refreshToken,
    saveFcmToken,
    removeFcmToken,
    getMetrics,
    getByUsername,
    getMe,
    linkSubscription,
    reconcileMercadoPagoForUser,
    uploadAvatar,
    deactivateAccount,
  } = getUserControllers(dependencyManager);
  const userRouter = Router();
  const path = "users";

  // Contra fuerza bruta: por IP (las respuestas ya no dicen si el usuario existe).
  userRouter.post(
    `/login`,
    createSimpleWindowRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 30,
      code: ERROR_CODES.AUTH_RATE_LIMITED,
      key: (req) => `login-ip:${clientIp(req)}`,
    }),
    login,
  );
  userRouter.post(`/${path}/refresh-token`, refreshToken);
  userRouter.post(`/${path}`, [jwtValidator], save);
  userRouter.get(`/${path}`, [jwtValidator, requireDashboardUser], get);
  userRouter.get(
    `/admin/${path}/birthdays`,
    [jwtValidator, requireDashboardUser],
    getUsersBirthdays,
  );
  userRouter.get(`/${path}/metrics`, [jwtValidator, requireDashboardUser], getMetrics);
  userRouter.post(`/${path}/fcm-token`, [jwtOrAppKeyAuth(jwtValidator)], saveFcmToken);
  userRouter.post(`/${path}/fcm-token/remove`, [jwtOrAppKeyAuth(jwtValidator)], removeFcmToken);
  userRouter.post(
    `/${path}/link-subscription`,
    [
      jwtOrAppKeyAuth(jwtValidator),
      createSimpleWindowRateLimiter({
        windowMs: 15 * 60 * 1000,
        max: 10,
        key: (req) => `link-subscription:${(req as any).auth?.id ?? clientIp(req)}`,
      }),
      // Además por IP: con muchas cuentas no se multiplican los intentos.
      createSimpleWindowRateLimiter({
        windowMs: 15 * 60 * 1000,
        max: 30,
        key: (req) => `link-subscription-ip:${clientIp(req)}`,
      }),
    ],
    linkSubscription
  );
  userRouter.get(`/${path}/get-by-username/:username`, [optionalAuth(jwtValidator)], getByUsername);
  // /me siempre devuelve al usuario autenticado (auth.id); allowOnlySelfOrAdmin acá daba 403
  // porque no hay :id en la ruta.
  userRouter.get(`/${path}/me`, [jwtOrAppKeyAuth(jwtValidator)], getMe);
  userRouter.get(`/${path}/:id`, [jwtValidator, allowOnlySelfOrAdmin], getById);
  userRouter.patch(`/admin/${path}/:id`, [jwtValidator, requireAdmin], edit);
  userRouter.post(
    `/admin/${path}/:id/mercadopago-reconcile`,
    [jwtValidator, requireAdmin],
    reconcileMercadoPagoForUser
  );
  userRouter.patch(`/${path}/:id`, authMeOrPatch, edit);
  userRouter.post(
    `/${path}/:id/avatar`,
    [...authMeOrPatch, uploadAvatarMiddleware],
    uploadAvatar
  );
  userRouter.post(
    `/${path}/:id/deactivate`,
    authMeOrPatch,
    deactivateAccount
  );
  userRouter.delete(`/${path}/:id`, [jwtValidator, requireDashboardUser], remove);
  return userRouter;
};
const getJwtValidator = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve("jwtValidator") as IJwtValidator;
};

export default getUserRoutes;
