import fs from "fs";
import multer from "multer";
import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import type { DependencyManager } from "../../../dependencyManager.js";
import configs from "../../../configs.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireRoles } from "../../../middlewares/RequireRoles.js";
import { GESTION_ROLES } from "../../adminUsers/core/domain/adminRoles.js";
import { ARCHIVO_CONFIG, ARCHIVO_MAX_BYTES, type ArchivoTipo } from "../core/domain/archivos.js";
import { CAMPOS_ARCHIVO, GestionE3Service, type ArchivosSubidos, type IGestionE3Service } from "../core/e3Service.js";
import { GestionArchivosDisco } from "./gestionArchivos.js";
import { GestionE3Repository } from "./e3Repository.js";

/**
 * Gestión interna: empresas, pasantes, pasantías y publicaciones (antes empresas.php, pasantes.php,
 * pasantias.php y publicaciones.php) y sus adjuntos. Roles Admin, GestionAdmin y Gestion.
 *
 *   GET /gestion/empresas?q=&contactada=0|1&realizaDonacion=0|1&tipoDonacionId=      (multipart: logo, contrato)
 *   GET /gestion/pasantes?q=&institutoId=&tipoPractica=&insercionLaboral=0|1         (multipart: cv)
 *   GET /gestion/pasantias?q=&pasanteId=&empresaId=&estado=programada|en_curso|finalizada&modalidad=&tieneSeguro=0|1
 *   GET /gestion/publicaciones?q=&medio=&estado=                                       (multipart: flyer)
 *   + GET/POST/PATCH/DELETE de cada uno con /:id.
 *   GET /gestion/opciones → { tiposDonacion, institutos, pasantes, empresas } ({ id, text }) para los selectores.
 *
 * Adjuntos: nunca públicos. GET /gestion/archivos/:tipo/:id/enlace (con login) devuelve un enlace
 * firmado de 10-15 minutos, ligado al archivo actual; GET /gestion/archivos/:tipo/:id/:exp/:sig lo
 * sirve (sin token: la firma es la autorización) con CSP sandbox y nosniff, como logo.php / cv.php.
 */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: ARCHIVO_MAX_BYTES, files: 2, fields: 40, fieldSize: 300 * 1024, parts: 50 },
});

/** multer de los campos del módulo, con sus errores traducidos a códigos y mensajes del sistema viejo. */
const archivos = (campos: readonly ArchivoTipo[]): RequestHandler => {
  const mw = upload.fields(campos.map((name) => ({ name, maxCount: 1 })));
  return (req: Request, res: Response, next: NextFunction) => {
    mw(req, res, (err: unknown) => {
      if (!err) return next();
      const e = err as { code?: string; field?: string };
      res.set("Cache-Control", "private, no-store");
      const campo = campos.find((c) => c === e.field);
      if (e.code === "LIMIT_FILE_SIZE") {
        const nombre = campo ? ARCHIVO_CONFIG[campo].nombre : "archivo";
        return ErrorResponse(
          res,
          new CodedError(ERROR_CODES.GAR_TOO_LARGE, `El ${nombre} supera el tamaño máximo de ${campo ? ARCHIVO_CONFIG[campo].maxBytes / 1048576 : 5} MB.`, 400),
        );
      }
      if (e.code === "LIMIT_UNEXPECTED_FILE" || e.code === "LIMIT_FILE_COUNT") {
        return ErrorResponse(
          res,
          new CodedError(ERROR_CODES.GAR_UNEXPECTED_FIELD, "Se envió un archivo que esta sección no acepta.", 400),
        );
      }
      return ErrorResponse(
        res,
        new CodedError(ERROR_CODES.GAR_UPLOAD_FAILED, "Hubo un problema al subir el archivo. Probá de nuevo.", 400),
      );
    });
  };
};

const filesOf = (req: Request): ArchivosSubidos => {
  const out: ArchivosSubidos = {};
  const f = (req as any).files as Record<string, Express.Multer.File[]> | undefined;
  for (const [k, list] of Object.entries(f ?? {})) {
    const file = list?.[0];
    if (file) out[k] = { originalname: file.originalname, size: file.size, buffer: file.buffer };
  }
  return out;
};

export const buildGestionE3Router = (auth: RequestHandler, service: IGestionE3Service): Router => {
  const router = Router();
  const guard = [auth, requireRoles(GESTION_ROLES)];

  const handle =
    (status: number, msg: string, fn: (req: Request) => Promise<unknown>) => (req: Request, res: Response) => {
      res.set("Cache-Control", "private, no-store");
      fn(req)
        .then((result) => SuccessResponse(res, status, msg, result))
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  // Empresas
  router.get("/gestion/empresas", guard, handle(200, "Empresas obtenidas", (req) => service.listEmpresas(req.query)));
  router.get("/gestion/empresas/:id", guard, handle(200, "Empresa obtenida", (req) => service.getEmpresa(req.params.id)));
  router.post(
    "/gestion/empresas",
    guard,
    archivos(CAMPOS_ARCHIVO.empresas),
    handle(201, "Empresa creada.", (req) => service.createEmpresa(req.body, filesOf(req))),
  );
  router.patch(
    "/gestion/empresas/:id",
    guard,
    archivos(CAMPOS_ARCHIVO.empresas),
    handle(200, "Empresa actualizada.", (req) => service.updateEmpresa(req.params.id, req.body, filesOf(req))),
  );
  router.delete("/gestion/empresas/:id", guard, handle(200, "Empresa eliminada.", (req) => service.deleteEmpresa(req.params.id)));

  // Pasantes
  router.get("/gestion/pasantes", guard, handle(200, "Pasantes obtenidos", (req) => service.listPasantes(req.query)));
  router.get("/gestion/pasantes/:id", guard, handle(200, "Pasante obtenido", (req) => service.getPasante(req.params.id)));
  router.post(
    "/gestion/pasantes",
    guard,
    archivos(CAMPOS_ARCHIVO.pasantes),
    handle(201, "Pasante creado.", (req) => service.createPasante(req.body, filesOf(req))),
  );
  router.patch(
    "/gestion/pasantes/:id",
    guard,
    archivos(CAMPOS_ARCHIVO.pasantes),
    handle(200, "Pasante actualizado.", (req) => service.updatePasante(req.params.id, req.body, filesOf(req))),
  );
  router.delete("/gestion/pasantes/:id", guard, handle(200, "Pasante eliminado.", (req) => service.deletePasante(req.params.id)));

  // Pasantías (sin archivos)
  router.get("/gestion/pasantias", guard, handle(200, "Pasantías obtenidas", (req) => service.listPasantias(req.query)));
  router.get("/gestion/pasantias/:id", guard, handle(200, "Pasantía obtenida", (req) => service.getPasantia(req.params.id)));
  router.post("/gestion/pasantias", guard, handle(201, "Pasantía creada.", (req) => service.createPasantia(req.body)));
  router.patch(
    "/gestion/pasantias/:id",
    guard,
    handle(200, "Pasantía actualizada.", (req) => service.updatePasantia(req.params.id, req.body)),
  );
  router.delete("/gestion/pasantias/:id", guard, handle(200, "Pasantía eliminada.", (req) => service.deletePasantia(req.params.id)));

  // Publicaciones
  router.get("/gestion/publicaciones", guard, handle(200, "Publicaciones obtenidas", (req) => service.listPublicaciones(req.query)));
  router.get(
    "/gestion/publicaciones/:id",
    guard,
    handle(200, "Publicación obtenida", (req) => service.getPublicacion(req.params.id)),
  );
  router.post(
    "/gestion/publicaciones",
    guard,
    archivos(CAMPOS_ARCHIVO.publicaciones),
    handle(201, "Publicación creada.", (req) => service.createPublicacion(req.body, filesOf(req))),
  );
  router.patch(
    "/gestion/publicaciones/:id",
    guard,
    archivos(CAMPOS_ARCHIVO.publicaciones),
    handle(200, "Publicación actualizada.", (req) => service.updatePublicacion(req.params.id, req.body, filesOf(req))),
  );
  router.delete(
    "/gestion/publicaciones/:id",
    guard,
    handle(200, "Publicación eliminada.", (req) => service.deletePublicacion(req.params.id)),
  );

  router.get("/gestion/opciones", guard, handle(200, "Opciones obtenidas", () => service.opciones()));

  // Adjuntos
  router.get(
    "/gestion/archivos/:tipo/:id/enlace",
    guard,
    handle(200, "Enlace generado", (req) => service.enlace(req.params.tipo, req.params.id)),
  );
  router.get("/gestion/archivos/:tipo/:id/:exp/:sig", (req: Request, res: Response) => {
    service
      .servir(req.params.tipo, req.params.id, req.params.exp, req.params.sig)
      .then((f) => {
        const stream = fs.createReadStream(f.path);
        stream.on("open", () => {
          res.status(200).set(f.headers);
          stream.pipe(res);
        });
        stream.on("error", () => {
          if (!res.headersSent) {
            res.set("Cache-Control", "private, no-store");
            ErrorResponse(res, new CodedError(ERROR_CODES.GAR_NOT_FOUND, "Archivo no encontrado.", 404));
          } else res.destroy();
        });
      })
      .catch((error) => {
        res.set("Cache-Control", "private, no-store");
        res.set("Referrer-Policy", "no-referrer");
        ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));
      });
  });

  return router;
};

const getGestionE3Routes = (dependencyManager: DependencyManager): Router => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const secret = String(configs.secret_key ?? "");
  return buildGestionE3Router(
    jwtValidator as unknown as RequestHandler,
    GestionE3Service(GestionE3Repository(), GestionArchivosDisco(), { secret }),
  );
};

export default getGestionE3Routes;
