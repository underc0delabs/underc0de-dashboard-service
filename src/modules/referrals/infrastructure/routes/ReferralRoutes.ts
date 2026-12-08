import { Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import type { IReferralActions } from "../../core/actions/referralActions.js";
import { ReferralControllers } from "../controllers/ReferralControllers.js";

const getReferralRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const actions = dependencyManager.resolve("referralActions") as IReferralActions;
  const { getMine } = ReferralControllers(actions);

  const router = Router();
  // Mi código de invitación, contador e invitados ("Mis invitados").
  router.get("/referrals/me", [jwtOrAppKeyAuth(jwtValidator)], getMine);
  return router;
};

export default getReferralRoutes;
