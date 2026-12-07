import { NextFunction, Request, Response } from "express";
import { AuthPayload } from "./JwtValidator/infrastructure/GetJwtValidator.js";

const deny = (res: Response, status: number, msg: string) =>
  res.status(status).json({ status, success: false, msg, type: "auth" });

/**
 * Usar después de jwtValidator. Solo usuarios del panel con rol Admin (no Editor).
 */
export const requireAdminRole = (req: Request, res: Response, next: NextFunction) => {
  const auth = (req as any).auth as AuthPayload | undefined;
  if (!auth) return deny(res, 401, "No autorizado");
  if (!auth.isDashboardUser || auth.role !== "admin") {
    return deny(res, 403, "Se requiere rol de administrador");
  }
  next();
};

/**
 * Usar después de jwtValidator. Rol Admin, o un usuario del panel sobre su propio registro
 * (params.id). Para /admin-users/:id: un Editor puede ver y editar solo su perfil.
 */
export const requireAdminRoleOrSelf = (req: Request, res: Response, next: NextFunction) => {
  const auth = (req as any).auth as AuthPayload | undefined;
  if (!auth) return deny(res, 401, "No autorizado");
  if (!auth.isDashboardUser) return deny(res, 403, "Se requieren permisos de administrador");
  if (auth.role === "admin") return next();
  if (String((req as any).params?.id ?? "") === String(auth.id)) return next();
  return deny(res, 403, "Solo podés ver o editar tu propio perfil");
};
