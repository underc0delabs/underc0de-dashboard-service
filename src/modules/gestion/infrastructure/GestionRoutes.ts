import { Request, RequestHandler, Response, Router } from "express";
import type { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requirePanelAccess } from "../../../middlewares/RequirePanelAccess.js";
import { hasPermission } from "../../../middlewares/panelRoutePermissions.js";
import { GestionService, type IGestionService } from "../core/gestionService.js";
import { GestionRepository } from "./gestionRepository.js";

/**
 * Gestión interna (antes underc0de.com/gestion). Admin o cuentas del panel con el permiso de la
 * página ("gestion-staff", "gestion-areas"; ver panelRoutePermissions.ts). La app: 403.
 *
 *   GET    /gestion/staff?q=&areaId=&estado=      GET /gestion/staff/:id
 *   POST   /gestion/staff                         PATCH /gestion/staff/:id     DELETE /gestion/staff/:id
 *   PUT    /gestion/staff/:id/miembro { usuarioId | null }   GET /gestion/staff/buscar-miembros?q=
 *   PUT    /gestion/usuarios/:id/staff { esStaff }   (el checkbox "Staff" de Usuarios; ver setStaffDeUsuario)
 * El vínculo con la cuenta de la app (miembro, sugerencias) solo lo ve quien tiene "gestion-staff":
 * el listado también lo leen Áreas y Merchandising, y a ellos les llega sin ese dato.
 *   GET    /gestion/areas?q=&encargadoId=         GET /gestion/areas/:id
 *   POST   /gestion/areas                         PATCH /gestion/areas/:id     DELETE /gestion/areas/:id
 */
export const buildGestionRouter = (auth: RequestHandler, service: IGestionService): Router => {
  const router = Router();
  const guard = [auth, requirePanelAccess];

  const handle =
    (status: number, msg: string, fn: (req: Request) => Promise<unknown>) => (req: Request, res: Response) => {
      res.set("Cache-Control", "private, no-store");
      fn(req)
        .then((result) => SuccessResponse(res, status, msg, result))
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  const withMiembros = (req: Request) => ({ withMiembros: hasPermission((req as any).auth, "gestion-staff") });
  router.get(
    "/gestion/staff",
    guard,
    handle(200, "Staff obtenido", (req) => service.listStaff(req.query, withMiembros(req))),
  );
  // Antes de /gestion/staff/:id para que "buscar-miembros" no se tome como id.
  router.get(
    "/gestion/staff/buscar-miembros",
    guard,
    handle(200, "Miembros encontrados", (req) => service.buscarMiembros(req.query)),
  );
  router.get(
    "/gestion/staff/:id",
    guard,
    handle(200, "Miembro obtenido", (req) => service.getStaff(req.params.id, withMiembros(req))),
  );
  router.put(
    "/gestion/staff/:id/miembro",
    guard,
    handle(200, "Vínculo con el miembro actualizado.", (req) => service.vincularMiembro(req.params.id, req.body)),
  );
  router.put(
    "/gestion/usuarios/:id/staff",
    guard,
    handle(200, "Staff actualizado.", (req) => service.staffDeUsuario(req.params.id, req.body)),
  );
  router.post("/gestion/staff", guard, handle(201, "Miembro del staff creado.", (req) => service.createStaff(req.body)));
  router.patch(
    "/gestion/staff/:id",
    guard,
    handle(200, "Miembro del staff actualizado.", (req) => service.updateStaff(req.params.id, req.body)),
  );
  router.delete(
    "/gestion/staff/:id",
    guard,
    handle(200, "Miembro del staff eliminado.", (req) => service.deleteStaff(req.params.id)),
  );

  router.get("/gestion/areas", guard, handle(200, "Áreas obtenidas", (req) => service.listAreas(req.query)));
  router.get("/gestion/areas/:id", guard, handle(200, "Área obtenida", (req) => service.getArea(req.params.id)));
  router.post("/gestion/areas", guard, handle(201, "Área creada.", (req) => service.createArea(req.body)));
  router.patch(
    "/gestion/areas/:id",
    guard,
    handle(200, "Área actualizada.", (req) => service.updateArea(req.params.id, req.body)),
  );
  router.delete("/gestion/areas/:id", guard, handle(200, "Área eliminada.", (req) => service.deleteArea(req.params.id)));

  return router;
};

const getGestionRoutes = (dependencyManager: DependencyManager): Router => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  return buildGestionRouter(jwtValidator as unknown as RequestHandler, GestionService(GestionRepository()));
};

export default getGestionRoutes;
