import { NextFunction, Request, Response } from "express";
import { requirePanelAccess } from "./RequirePanelAccess.js";

/**
 * Use after jwtValidator. Rutas del panel de la app: Admin, o una cuenta del panel con el permiso
 * de la sección (ver panelRoutePermissions.ts). Una ruta sin permiso asignado es solo de Admin.
 */
export const requireAdmin = (req: Request, res: Response, next: NextFunction) => requirePanelAccess(req, res, next);
