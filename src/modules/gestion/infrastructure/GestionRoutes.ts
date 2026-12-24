import { Request, RequestHandler, Response, Router } from "express";
import type { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireRoles } from "../../../middlewares/RequireRoles.js";
import { GESTION_ROLES } from "../../adminUsers/core/domain/adminRoles.js";
import { GestionService, type IGestionService } from "../core/gestionService.js";
import { GestionRepository } from "./gestionRepository.js";

/**
 * Gestión interna (antes underc0de.com/gestion). Solo usuarios del panel con rol Admin,
 * GestionAdmin o Gestion (los mismos permisos que tenía cualquier usuario del sistema viejo
 * sobre staff y áreas). Editor y los usuarios de la app: 403.
 *
 *   GET    /gestion/staff?q=&areaId=&estado=      GET /gestion/staff/:id
 *   POST   /gestion/staff                         PATCH /gestion/staff/:id     DELETE /gestion/staff/:id
 *   GET    /gestion/areas?q=&encargadoId=         GET /gestion/areas/:id
 *   POST   /gestion/areas                         PATCH /gestion/areas/:id     DELETE /gestion/areas/:id
 */
export const buildGestionRouter = (auth: RequestHandler, service: IGestionService): Router => {
  const router = Router();
  const guard = [auth, requireRoles(GESTION_ROLES)];

  const handle =
    (status: number, msg: string, fn: (req: Request) => Promise<unknown>) => (req: Request, res: Response) => {
      res.set("Cache-Control", "private, no-store");
      fn(req)
        .then((result) => SuccessResponse(res, status, msg, result))
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  router.get("/gestion/staff", guard, handle(200, "Staff obtenido", (req) => service.listStaff(req.query)));
  router.get("/gestion/staff/:id", guard, handle(200, "Miembro obtenido", (req) => service.getStaff(req.params.id)));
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
