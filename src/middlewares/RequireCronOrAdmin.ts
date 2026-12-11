import { NextFunction, Request, Response } from "express";
import { IJwtValidator } from "./JwtValidator/core/IJwtValidator.js";
import { requireAdmin } from "./RequireAdmin.js";
import { cronSecretMatches } from "./cronSecret.js";

/**
 * Rutas /cron/*: acepta X-Cron-Secret (servidor / pm2) o JWT de admin del panel.
 */
export const requireCronOrAdmin = (jwtValidator: IJwtValidator) => {
  return (req: Request, res: Response, next: NextFunction) => {
    // Comparación en tiempo constante.
    if (cronSecretMatches(req.header("x-cron-secret"))) {
      return next();
    }

    return jwtValidator(req, res, () => requireAdmin(req, res, next));
  };
};
