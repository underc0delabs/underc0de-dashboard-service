import { Request, RequestHandler, Response, Router } from "express";
import type { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireRoles } from "../../../middlewares/RequireRoles.js";
import { GESTION_ROLES } from "../../adminUsers/core/domain/adminRoles.js";
import { CatalogosService, type Catalogo, type ICatalogosService } from "../core/catalogosService.js";
import { CatalogosRepository } from "./catalogosRepository.js";

/**
 * Catálogos de la gestión interna. Solo usuarios del panel con rol Admin, GestionAdmin o
 * Gestion (como cualquier usuario del sistema viejo). Editor y los usuarios de la app: 403.
 * Para cada uno (institutos, tipos-donacion, proveedores, speakers, merchandising):
 *
 *   GET    /gestion/<x>?q=…            (proveedores: &pais=&provincia=; speakers: &modalidad=&tipoCharla=;
 *                                        merchandising: &responsableId=)
 *   GET    /gestion/<x>/sugerencias    valores ya cargados para los buscadores
 *   GET    /gestion/<x>/:id
 *   POST   /gestion/<x>                PATCH /gestion/<x>/:id      DELETE /gestion/<x>/:id
 */
export const CATALOGO_PATHS: Record<Catalogo, { path: string; singular: string; plural: string }> = {
  institutos: { path: "institutos", singular: "Instituto", plural: "Institutos" },
  tiposDonacion: { path: "tipos-donacion", singular: "Tipo de donación", plural: "Tipos de donación" },
  proveedores: { path: "proveedores", singular: "Proveedor", plural: "Proveedores" },
  speakers: { path: "speakers", singular: "Speaker", plural: "Speakers" },
  merchandising: { path: "merchandising", singular: "Producto", plural: "Merchandising" },
};

export const buildCatalogosRouter = (auth: RequestHandler, service: ICatalogosService): Router => {
  const router = Router();
  const guard = [auth, requireRoles(GESTION_ROLES)];

  const handle =
    (status: number, msg: string, fn: (req: Request) => Promise<unknown>) => (req: Request, res: Response) => {
      res.set("Cache-Control", "private, no-store");
      fn(req)
        .then((result) => SuccessResponse(res, status, msg, result))
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  for (const [kind, { path, singular, plural }] of Object.entries(CATALOGO_PATHS) as Array<
    [Catalogo, (typeof CATALOGO_PATHS)[Catalogo]]
  >) {
    const base = `/gestion/${path}`;
    // Los mensajes son los del PHP ("Instituto creado.", "Producto actualizado.", ...).
    router.get(base, guard, handle(200, `${plural} obtenidos`, (req) => service.list(kind, req.query)));
    router.get(`${base}/sugerencias`, guard, handle(200, "Sugerencias obtenidas", () => service.suggestions(kind)));
    router.get(`${base}/:id`, guard, handle(200, `${singular} obtenido`, (req) => service.get(kind, req.params.id)));
    router.post(base, guard, handle(201, `${singular} creado.`, (req) => service.create(kind, req.body)));
    router.patch(
      `${base}/:id`,
      guard,
      handle(200, `${singular} actualizado.`, (req) => service.update(kind, req.params.id, req.body)),
    );
    router.delete(
      `${base}/:id`,
      guard,
      handle(200, `${kind === "merchandising" ? "Producto de merchandising" : singular} eliminado.`, (req) =>
        service.remove(kind, req.params.id),
      ),
    );
  }

  return router;
};

const getCatalogosRoutes = (dependencyManager: DependencyManager): Router => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  return buildCatalogosRouter(jwtValidator as unknown as RequestHandler, CatalogosService(CatalogosRepository()));
};

export default getCatalogosRoutes;
