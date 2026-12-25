import { NextFunction, Request, Response } from "express";
import { requirePanelAccess } from "./RequirePanelAccess.js";

/**
 * Use after jwtValidator. Igual que requireAdmin: Admin, o una cuenta del panel con el permiso de
 * la sección de esta ruta (ver panelRoutePermissions.ts). Usuarios de la app: nunca.
 */
export const requireDashboardUser = (req: Request, res: Response, next: NextFunction) =>
  requirePanelAccess(req, res, next);
