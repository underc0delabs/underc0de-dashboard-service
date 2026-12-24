import { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "../helpers/errorCodes.js";
import { hasUcdayAccess } from "../modules/adminUsers/core/domain/adminRoles.js";
import { AuthPayload } from "./JwtValidator/infrastructure/GetJwtValidator.js";

/**
 * Usar después de jwtValidator. Underc0de Day (/ucday): usuarios del panel con rol Admin o UcDay,
 * o cualquier otra cuenta del panel con acceso a Underc0de Day (AdminUsers.accesoUcday, que el
 * jwtValidator lee de la base y deja en req.auth.ucday). Usuarios de la app: nunca.
 */
export const requireUcday = (req: Request, res: Response, next: NextFunction) => {
  const auth = (req as any).auth as AuthPayload | undefined;
  if (!auth) {
    return res.status(401).json({ status: 401, success: false, msg: "No autorizado", type: "auth" });
  }
  if (!auth.isDashboardUser || !hasUcdayAccess(auth.role, auth.ucday === true)) {
    return res.status(403).json({
      status: 403,
      success: false,
      msg: "Tu cuenta no tiene acceso a Underc0de Day",
      code: ERROR_CODES.AUTH_ROLE_FORBIDDEN,
      type: "auth",
    });
  }
  next();
};

/** Solo Admin dentro de /ucday (por ejemplo, borrar una edición). */
export const requireUcdayAdmin = (req: Request, res: Response, next: NextFunction) => {
  const auth = (req as any).auth as AuthPayload | undefined;
  if (!auth) return res.status(401).json({ status: 401, success: false, msg: "No autorizado", type: "auth" });
  if (!auth.isDashboardUser || auth.role !== "admin") {
    return res.status(403).json({
      status: 403,
      success: false,
      msg: "Solo un Admin puede hacer esto",
      code: ERROR_CODES.AUTH_ROLE_FORBIDDEN,
      type: "auth",
    });
  }
  next();
};
