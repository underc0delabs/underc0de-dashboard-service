import { Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireAdmin } from "../../../../middlewares/RequireAdmin.js";
import { requirePanelAccess } from "../../../../middlewares/RequirePanelAccess.js";
import { getAdminMemberControllers } from "../controllers/controllersProvider.js";

const getAdminMemberRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve(
    "jwtValidator"
  ) as IJwtValidator;
  const {
    provision,
    getByAppUser,
    patchForum,
    patchMercadoPago,
    linkSubscription,
    getForumAccountLink,
    previewForumMember,
    linkForumAccount,
    unlinkForumAccount,
  } = getAdminMemberControllers(dependencyManager);

  const router = Router();
  const base = "admin/members";

  router.post(`/${base}/provision`, [jwtValidator, requireAdmin], provision);
  router.get(
    `/${base}/by-app-user/:appUserId`,
    [jwtValidator, requireAdmin],
    getByAppUser
  );
  router.patch(
    `/${base}/by-app-user/:appUserId/forum`,
    [jwtValidator, requireAdmin],
    patchForum
  );
  router.patch(
    `/${base}/by-app-user/:appUserId/mercadopago`,
    [jwtValidator, requireAdmin],
    patchMercadoPago
  );
  router.post(
    `/${base}/by-app-user/:appUserId/link-subscription`,
    [jwtValidator, requireAdmin],
    linkSubscription
  );

  // Vínculo cuenta de la app ↔ miembro del foro (ForumAccountLinks). Vincular decide
  // quién entra a la cuenta con el login del foro: solo rol Admin del panel (no Editor).
  // Admin o el permiso "alta-miembro" (ver panelRoutePermissions.ts).
  const adminRole = [jwtValidator, requirePanelAccess];
  router.get(`/${base}/forum-members/:idMember`, adminRole, previewForumMember);
  router.get(`/${base}/by-app-user/:appUserId/forum-link`, adminRole, getForumAccountLink);
  router.post(`/${base}/by-app-user/:appUserId/forum-link`, adminRole, linkForumAccount);
  router.delete(`/${base}/by-app-user/:appUserId/forum-link`, adminRole, unlinkForumAccount);

  return router;
};

export default getAdminMemberRoutes;
