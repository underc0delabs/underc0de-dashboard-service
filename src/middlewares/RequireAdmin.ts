import { NextFunction, Request, Response } from "express";
import { AuthPayload } from "./JwtValidator/infrastructure/GetJwtValidator.js";
import { isConfinedRole } from "../modules/adminUsers/core/domain/adminRoles.js";

/**
 * Use after jwtValidator. Ensures the authenticated user is an admin of the app panel
 * (Admin or Editor). Gestion and UcDay roles are rejected.
 */
export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
  const auth = (req as any).auth as AuthPayload | undefined;
  if (!auth) {
    return res.status(401).json({
      status: 401,
      success: false,
      msg: "No autorizado",
      type: "auth",
    });
  }
  // Los roles de gestión (Gestion / GestionAdmin) y UcDay no entran a las rutas de la app.
  if ((!auth.isAdmin && !auth.isDashboardUser) || isConfinedRole(auth.role)) {
    return res.status(403).json({
      status: 403,
      success: false,
      msg: "Se requieren permisos de administrador",
      type: "auth",
    });
  }
  next();
};
