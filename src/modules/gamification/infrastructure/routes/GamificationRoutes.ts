import { Request, Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth, optionalAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { getGamificationControllers } from "../controllers/controllersProvider.js";
import { clientIp } from "../../../../middlewares/clientIp.js";

const authKey = (req: Request, scope: string) =>
  `${(req as { auth?: { id?: string } }).auth?.id ?? clientIp(req)}|${scope}`;

const getGamificationRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const auth = jwtOrAppKeyAuth(jwtValidator);
  const { getMyBadges, getPublicBadges, recordActivity, getLeaderboard, getMyLevel } =
    getGamificationControllers(dependencyManager);

  // Las rutas "me" pueden consultar la API del foro: limitamos por usuario.
  const meLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 30,
    key: (req) => authKey(req, "gamification-me"),
  });
  const publicLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 120,
    key: (req) => `${clientIp(req)}|gamification-public`,
  });

  const router = Router();

  // /users/me/* antes que /users/:id/* para que "me" no se tome como id.
  router.get("/users/me/badges", auth, meLimiter, getMyBadges);
  router.post("/users/me/activity", auth, meLimiter, recordActivity);
  router.get("/users/me/level", auth, meLimiter, getMyLevel);
  router.get("/users/:id/badges", publicLimiter, getPublicBadges);
  router.get("/leaderboard", publicLimiter, optionalAuth(jwtValidator), getLeaderboard);

  return router;
};

export default getGamificationRoutes;
