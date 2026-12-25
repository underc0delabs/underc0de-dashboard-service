import { Request, RequestHandler, Response, Router } from "express";
import type { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { getFileUrl } from "../../../helpers/file-url.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requirePanelAccess } from "../../../middlewares/RequirePanelAccess.js";
import { hasPermission, isSuperAdmin } from "../../../middlewares/panelRoutePermissions.js";
import { withEventImageUpload } from "../../events/infrastructure/middlewares/withEventImageUpload.js";
import { GestionEventosService, type IGestionEventosService, type ImagenSubida } from "../core/eventosService.js";
import { GestionEventosRepository } from "./eventosRepository.js";

/**
 * Eventos fusionados vistos desde la gestión, calendario y tablero (antes eventos.php,
 * calendario.php y dashboard.php). Permisos "eventos-gestion", "gestion-calendario" y
 * "gestion-dashboard" (Admin siempre); la app: 403.
 *
 *   GET    /gestion/eventos?q=&eventType=&modality=&visibleInApp=0|1&when=upcoming|past
 *   GET    /gestion/eventos/opciones     → { staff, merchandising, speakers } ({ id, text })
 *   GET    /gestion/eventos/:id
 *   POST   /gestion/eventos              JSON o multipart (Admin: archivo "image")
 *   PATCH  /gestion/eventos/:id          idem (formulario completo, como eventos.php)
 *   DELETE /gestion/eventos/:id
 *   GET    /gestion/calendario?mes=YYYY-MM
 *   GET    /gestion/dashboard
 *
 * Qué puede cada rol con cada evento: ver core/eventosService.ts (permisos). La app nunca ve
 * nada de esto: /events sale de events/core/publicEvent.ts.
 */

export const buildGestionEventosRouter = (auth: RequestHandler, service: IGestionEventosService): Router => {
  const router = Router();
  const guard = [auth, requirePanelAccess];
  // Para los permisos de cada evento (eventosService.permisosDe) cuenta como "admin" quien además
  // maneja el calendario de la app (permiso "eventos"): ya puede publicar, cambiar la foto y borrar
  // esos eventos desde /admin/events, así que acá no gana nada nuevo.
  const roleOf = (req: Request) => {
    const auth = (req as any).auth;
    return isSuperAdmin(auth) || hasPermission(auth, "eventos") ? "admin" : String(auth?.role ?? "");
  };
  const imageOf = (req: Request): ImagenSubida | undefined => {
    const f = (req as any).file as Express.Multer.File | undefined;
    return f ? { originalname: f.originalname, mimetype: f.mimetype, size: f.size, buffer: f.buffer } : undefined;
  };

  const handle =
    (status: number, msg: string, fn: (req: Request) => Promise<unknown>) => (req: Request, res: Response) => {
      res.set("Cache-Control", "private, no-store");
      fn(req)
        .then((result) => SuccessResponse(res, status, msg, result))
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  router.get("/gestion/eventos", guard, handle(200, "Eventos obtenidos", (req) => service.list(req.query, roleOf(req))));
  router.get("/gestion/eventos/opciones", guard, handle(200, "Opciones obtenidas", () => service.opciones()));
  router.get("/gestion/eventos/:id", guard, handle(200, "Evento obtenido", (req) => service.get(req.params.id, roleOf(req))));
  router.post(
    "/gestion/eventos",
    guard,
    withEventImageUpload,
    handle(201, "Evento creado.", (req) => service.create(req.body, roleOf(req), imageOf(req))),
  );
  router.patch(
    "/gestion/eventos/:id",
    guard,
    withEventImageUpload,
    handle(200, "Evento actualizado.", (req) => service.update(req.params.id, req.body, roleOf(req), imageOf(req))),
  );
  router.delete(
    "/gestion/eventos/:id",
    guard,
    handle(200, "Evento eliminado.", (req) => service.remove(req.params.id, roleOf(req))),
  );
  router.get("/gestion/calendario", guard, handle(200, "Calendario obtenido", (req) => service.calendario(req.query)));
  router.get("/gestion/dashboard", guard, handle(200, "Tablero obtenido", () => service.dashboard()));

  return router;
};

const getGestionEventosRoutes = (dependencyManager: DependencyManager): Router => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const fileStorageService = dependencyManager.resolve("fileStorageService") as {
    saveFile: (file: Express.Multer.File, subfolder: string) => Promise<string>;
  };
  const service = GestionEventosService(GestionEventosRepository(), {
    // La foto del evento es la misma de la app (carpeta "events"); solo la sube Admin.
    // withEventImageUpload ya verificó el contenido y fijó la extensión.
    guardarImagen: (file) => fileStorageService.saveFile(file as unknown as Express.Multer.File, "events"),
    imageUrl: (p) => getFileUrl(p),
  });
  return buildGestionEventosRouter(jwtValidator as unknown as RequestHandler, service);
};

export default getGestionEventosRoutes;
