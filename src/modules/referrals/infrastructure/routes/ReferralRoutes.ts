import { Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { clientIp } from "../../../../middlewares/clientIp.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import type { IReferralActions } from "../../core/actions/referralActions.js";
import { ReferralControllers } from "../controllers/ReferralControllers.js";

const getReferralRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const actions = dependencyManager.resolve("referralActions") as IReferralActions;
  const { getMine, claim } = ReferralControllers(actions);
  // Probar códigos al azar no sirve (31^8 combinaciones), pero igual se limita
  // por cuenta y por IP para que nadie use esto para enumerar.
  const claimByUser = createSimpleWindowRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    key: req => `referral-claim:u:${(req as { auth?: { id?: string } }).auth?.id ?? "?"}`,
  });
  const claimByIp = createSimpleWindowRateLimiter({
    windowMs: 60 * 60 * 1000,
    max: 30,
    key: req => `referral-claim:ip:${clientIp(req)}`,
  });

  const router = Router();
  // Mi código de invitación, contador e invitados ("Mis invitados").
  router.get("/referrals/me", [jwtOrAppKeyAuth(jwtValidator)], getMine);
  router.post(
    "/referrals/claim",
    [jwtOrAppKeyAuth(jwtValidator), claimByIp, claimByUser],
    claim,
  );
  return router;
};

export default getReferralRoutes;
