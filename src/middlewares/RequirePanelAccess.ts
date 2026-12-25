import { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "../helpers/errorCodes.js";
import { AuthPayload } from "./JwtValidator/infrastructure/GetJwtValidator.js";
import { panelMayAccess, requestPathOf } from "./panelRoutePermissions.js";

/**
 * Usar después de jwtValidator. Solo cuentas del panel con permiso para ESTA ruta (tabla de
 * panelRoutePermissions.ts; Admin siempre). Usuarios de la app: nunca. El jwtValidator ya aplica
 * la misma tabla a todo token del panel; esto la repite en la ruta (defensa en profundidad).
 */
export const requirePanelAccess = (req: Request, res: Response, next: NextFunction) => {
  const auth = (req as any).auth as AuthPayload | undefined;
  if (!auth) {
    return res.status(401).json({ status: 401, success: false, msg: "No autorizado", type: "auth" });
  }
  if (!panelMayAccess(auth, req.method, requestPathOf(req))) {
    return res.status(403).json({
      status: 403,
      success: false,
      msg: "Tu cuenta no tiene permiso para esta sección",
      code: ERROR_CODES.AUTH_ROLE_FORBIDDEN,
      type: "auth",
    });
  }
  next();
};
