import { Request, Response, Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth, optionalAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { getConnectionControllers } from "../controllers/controllersProvider.js";
import { clientIp } from "../../../../middlewares/clientIp.js";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { getActorId } from "../controllers/ConnectionControllers.js";
import { buildFriendProfileService } from "../friendProfileSources.js";
import { buildFriendsPresenceService } from "../friendsPresenceSources.js";

const getConnectionRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = getJwtValidator(dependencyManager);
  const auth = [jwtOrAppKeyAuth(jwtValidator)];
  const {
    resolve,
    ensureShareCode,
    rotateShareCode,
    sendFriendRequest,
    acceptFriendRequest,
    rejectFriendRequest,
    cancelFriendRequest,
    removeFriend,
    listFriends,
    listFriendsBirthdays,
    listIncomingRequests,
    listOutgoingRequests,
    followUser,
    unfollowUser,
    listFollowing,
    listFollowers,
    blockUser,
  } = getConnectionControllers(dependencyManager);

  const resolveLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 120,
    key: (req) => `${clientIp(req)}|connections-resolve`,
  });

  // Perfil de amigo: varias fuentes (foro incluido) por pedido → límite por usuario.
  const profileLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 30,
    key: (req) => {
      const id = getActorId(req);
      return `${Number.isSafeInteger(id) && id > 0 ? `u:${id}` : `ip:${clientIp(req)}`}|friend-profile`;
    },
  });
  const profileIpLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 120,
    key: (req) => `${clientIp(req)}|friend-profile-ip`,
  });
  const friendProfile = buildFriendProfileService(dependencyManager);

  // Amigos conectados: consulta al foro (cacheada 30 s por usuario) → límite por usuario e IP.
  const presenceLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 30,
    key: (req) => {
      const id = getActorId(req);
      return `${Number.isSafeInteger(id) && id > 0 ? `u:${id}` : `ip:${clientIp(req)}`}|friends-online`;
    },
  });
  const presenceIpLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 120,
    key: (req) => `${clientIp(req)}|friends-online-ip`,
  });
  const friendsPresence = buildFriendsPresenceService(dependencyManager);

  const router = Router();
  const path = "connections";

  router.get(`/${path}/resolve`, resolveLimiter, optionalAuth(jwtValidator), resolve);

  router.get(`/${path}/share-code`, auth, ensureShareCode);
  router.post(`/${path}/share-code/rotate`, auth, rotateShareCode);

  router.post(`/${path}/friend-requests`, auth, sendFriendRequest);
  router.get(`/${path}/friend-requests/incoming`, auth, listIncomingRequests);
  router.get(`/${path}/friend-requests/outgoing`, auth, listOutgoingRequests);
  router.post(`/${path}/friend-requests/:id/accept`, auth, acceptFriendRequest);
  router.post(`/${path}/friend-requests/:id/reject`, auth, rejectFriendRequest);
  router.delete(`/${path}/friend-requests/:id`, auth, cancelFriendRequest);

  router.get(`/${path}/friends`, auth, listFriends);
  router.get(`/${path}/friends/birthdays`, auth, listFriendsBirthdays);
  /**
   * Quiénes de MIS amigos están conectados (id del JWT). Respeta "ocultar mi estado" del
   * foro; ver core/friendsPresence. Ante un error, sin detalles.
   */
  router.get(`/${path}/friends/online`, presenceIpLimiter, auth, presenceLimiter, (req: Request, res: Response) => {
    friendsPresence
      .get(getActorId(req))
      .then((result) => {
        res.set("Cache-Control", "private, no-store");
        SuccessResponse(res, 200, "Amigos conectados", result);
      })
      .catch((error) => {
        console.warn("[friends-online] error:", error instanceof Error ? error.message : error);
        ErrorResponse(res, new Error("No se pudo obtener quién está conectado"), 500);
      });
  });
  router.delete(`/${path}/friends/:userId`, auth, removeFriend);
  const profileHandler = (friendsOnly: boolean) => (req: Request, res: Response) => {
    // Id estricto: "12abc" o "1e3" son 404 como cualquier usuario inexistente.
    const raw = String(req.params.userId ?? "");
    const targetId = /^[0-9]{1,10}$/.test(raw) ? Number(raw) : NaN;
    friendProfile
      .get(getActorId(req), targetId, { friendsOnly })
      .then((profile) => SuccessResponse(res, 200, "Perfil obtenido", profile))
      .catch((error) => {
        const err = error instanceof Error ? error : new Error(String(error));
        ErrorResponse(res, err, err.name === "ConnectionNotFoundException" ? 404 : undefined);
      });
  };
  // Ruta vieja (apps anteriores): solo amigos. Mismo límite que la nueva (comparten la cuenta).
  router.get(`/${path}/friends/:userId/profile`, profileIpLimiter, auth, profileLimiter, profileHandler(true));

  router.get(`/${path}/follows/following`, auth, listFollowing);
  router.get(`/${path}/follows/followers`, auth, listFollowers);
  router.post(`/${path}/follows/:userId`, auth, followUser);
  router.delete(`/${path}/follows/:userId`, auth, unfollowUser);

  router.post(`/${path}/block/:userId`, auth, blockUser);

  // Perfil de cualquier usuario activo: completo para amigos, básico para el resto.
  router.get(`/${path}/users/:userId/profile`, profileIpLimiter, auth, profileLimiter, profileHandler(false));

  return router;
};

const getJwtValidator = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve("jwtValidator") as IJwtValidator;
};

export default getConnectionRoutes;
