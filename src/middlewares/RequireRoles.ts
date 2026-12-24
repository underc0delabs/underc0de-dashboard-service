import { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "../helpers/errorCodes.js";
import type { AuthRole } from "../modules/adminUsers/core/domain/adminRoles.js";
import { AuthPayload } from "./JwtValidator/infrastructure/GetJwtValidator.js";

/**
 * Usar después de jwtValidator. Solo usuarios del panel con alguno de los roles dados
 * (en minúscula, ver adminRoles.ts). Admin no pasa automáticamente: hay que listarlo.
 *
 *   router.get("/gestion/staff", [jwtValidator, requireRoles(GESTION_ROLES)], handler)
 */
export const requireRoles =
  (roles: readonly AuthRole[]) => (req: Request, res: Response, next: NextFunction) => {
    const auth = (req as any).auth as AuthPayload | undefined;
    if (!auth) {
      return res.status(401).json({ status: 401, success: false, msg: "No autorizado", type: "auth" });
    }
    if (!auth.isDashboardUser || !roles.includes(String(auth.role ?? "") as AuthRole)) {
      return res.status(403).json({
        status: 403,
        success: false,
        msg: "Tu rol no tiene acceso a esta sección",
        code: ERROR_CODES.AUTH_ROLE_FORBIDDEN,
        type: "auth",
      });
    }
    next();
  };
