import fs from "fs";
import multer from "multer";
import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import type { DependencyManager } from "../../../dependencyManager.js";
import configs from "../../../configs.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireUcday } from "../../../middlewares/RequireUcday.js";
import { AsistenteService, type IAsistenteService } from "../core/asistenteService.js";
import { ConocimientoService, type IConocimientoService } from "../core/conocimientoService.js";
import { IMAGEN_MAX_BYTES } from "../core/domain/tareaImagenes.js";
import { KB_ARCHIVO_MAX_BYTES } from "../core/domain/kbExtraer.js";
import { TareasService, type ITareasService } from "../core/tareasService.js";
import { claudeLlamar } from "./asistenteClaude.js";
import { AsistenteRepository, ConocimientoRepository } from "./conocimientoRepository.js";
import { TareasDisco } from "./tareasDisco.js";
import { TareasRepository } from "./tareasRepository.js";
import { copiarColumnas } from "./legacyImporterTareas.js";
import { copiaCatalogosHooks } from "./ucdayRepository.js";

// Al crear una edición copiando catálogos de otra, también se copian las columnas del tablero.
if (!copiaCatalogosHooks.includes(copiarColumnas)) copiaCatalogosHooks.push(copiarColumnas);

/**
 * Underc0de Day: tareas (kanban), base de conocimiento y asistente IA, por edición.
 * Guard: jwtValidator + requireUcday (Admin, rol UcDay o cuentas con acceso a Underc0de Day).
 *
 *   GET    /ucday/ediciones/:ed/tareas                         tablero: columnas, tareas, staff, hoy
 *   POST   /ucday/ediciones/:ed/tareas                         crear tarea
 *   GET    /ucday/ediciones/:ed/tareas/:id                     detalle (comentarios + imágenes con enlace firmado)
 *   PATCH  /ucday/ediciones/:ed/tareas/:id                     editar
 *   DELETE /ucday/ediciones/:ed/tareas/:id                     borrar (y sus imágenes del disco)
 *   POST   /ucday/ediciones/:ed/tareas/:id/mover               { columnaId, ordenIds }
 *   POST   /ucday/ediciones/:ed/tareas/:id/comentarios         { texto }
 *   DELETE /ucday/ediciones/:ed/tareas/comentarios/:id         (solo su autor o un Admin)
 *   POST   /ucday/ediciones/:ed/tareas/:id/imagenes            multipart: archivo (JPG/PNG/GIF/WEBP, 3 MB)
 *   DELETE /ucday/ediciones/:ed/tareas/imagenes/:id
 *   POST   /ucday/ediciones/:ed/tareas-columnas                { nombre }
 *   PATCH  /ucday/ediciones/:ed/tareas-columnas/:id            { nombre }
 *   DELETE /ucday/ediciones/:ed/tareas-columnas/:id
 *   POST   /ucday/ediciones/:ed/tareas-columnas/:id/mover      { dir: izq|der }
 *   GET    /ucday/tareas/imagenes/:id/:exp/:sig                sirve la imagen (la firma es la autorización)
 *
 *   GET    /ucday/ediciones/:ed/conocimiento                   texto libre + documentos
 *   PUT    /ucday/ediciones/:ed/conocimiento/texto             { texto }
 *   POST   /ucday/ediciones/:ed/conocimiento/archivos          multipart: archivo (txt, md, csv, json, log, docx, pdf; 12 MB)
 *   DELETE /ucday/ediciones/:ed/conocimiento/archivos/:id
 *
 *   GET    /ucday/asistente/estado                             { habilitado, motivo, gastoMesUsd, topeMesUsd }
 *   POST   /ucday/ediciones/:ed/asistente                      { question, history } → { answer, indicators, charts }
 */

const uploader = (maxBytes: number, demasiado: string, code: string): RequestHandler => {
  const mw = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1, fields: 10, fieldSize: 10 * 1024, parts: 12 },
  }).single("archivo");
  return (req: Request, res: Response, next: NextFunction) => {
    mw(req, res, (err: unknown) => {
      if (!err) return next();
      res.set("Cache-Control", "private, no-store");
      const e = err as { code?: string };
      if (e.code === "LIMIT_FILE_SIZE") return ErrorResponse(res, new CodedError(code, demasiado, 400));
      return ErrorResponse(res, new CodedError(code, "Hubo un problema al subir el archivo. Probá de nuevo.", 400));
    });
  };
};

const fileOf = (req: Request) => {
  const f = (req as any).file as Express.Multer.File | undefined;
  return f ? { originalname: f.originalname, size: f.size, buffer: f.buffer } : undefined;
};

const actorOf = (req: Request) => {
  const a = (req as any).auth ?? {};
  return { id: a.id, role: a.role };
};

export const buildUcdayTareasRouter = (
  auth: RequestHandler,
  tareas: ITareasService,
  kb: IConocimientoService,
  asistente: IAsistenteService,
): Router => {
  const router = Router();
  const guard = [auth, requireUcday];
  const E = "/ucday/ediciones/:ed";

  const handle =
    (status: number, msg: string, fn: (req: Request) => Promise<unknown>) => (req: Request, res: Response) => {
      res.set("Cache-Control", "private, no-store");
      fn(req)
        .then((result) => SuccessResponse(res, status, msg, result))
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  // Tareas
  router.get(`${E}/tareas`, guard, handle(200, "Tablero obtenido", (r) => tareas.tablero(r.params.ed)));
  router.post(`${E}/tareas`, guard, handle(201, "Tarea creada.", (r) => tareas.crearTarea(r.params.ed, r.body)));
  router.delete(
    `${E}/tareas/comentarios/:id`,
    guard,
    handle(200, "Comentario borrado.", (r) => tareas.borrarComentario(r.params.ed, r.params.id, actorOf(r))),
  );
  router.delete(`${E}/tareas/imagenes/:id`, guard, handle(200, "Imagen borrada.", (r) => tareas.borrarImagen(r.params.ed, r.params.id)));
  router.get(`${E}/tareas/:id`, guard, handle(200, "Tarea obtenida", (r) => tareas.detalleTarea(r.params.ed, r.params.id)));
  router.patch(`${E}/tareas/:id`, guard, handle(200, "Tarea guardada.", (r) => tareas.editarTarea(r.params.ed, r.params.id, r.body)));
  router.delete(`${E}/tareas/:id`, guard, handle(200, "Tarea eliminada.", (r) => tareas.borrarTarea(r.params.ed, r.params.id)));
  router.post(`${E}/tareas/:id/mover`, guard, handle(200, "Tarea movida.", (r) => tareas.moverTarea(r.params.ed, r.params.id, r.body)));
  router.post(
    `${E}/tareas/:id/comentarios`,
    guard,
    handle(201, "Comentario agregado.", (r) => tareas.comentar(r.params.ed, r.params.id, r.body, actorOf(r))),
  );
  router.post(
    `${E}/tareas/:id/imagenes`,
    guard,
    uploader(IMAGEN_MAX_BYTES, "La imagen supera los 3 MB.", ERROR_CODES.UDY_IMG_TOO_LARGE),
    handle(201, "Imagen subida.", (r) => tareas.subirImagen(r.params.ed, r.params.id, fileOf(r))),
  );

  // Columnas
  router.post(`${E}/tareas-columnas`, guard, handle(201, "Columna creada.", (r) => tareas.crearColumna(r.params.ed, r.body)));
  router.patch(
    `${E}/tareas-columnas/:id`,
    guard,
    handle(200, "Columna renombrada.", (r) => tareas.renombrarColumna(r.params.ed, r.params.id, r.body)),
  );
  router.delete(`${E}/tareas-columnas/:id`, guard, handle(200, "Columna eliminada.", (r) => tareas.borrarColumna(r.params.ed, r.params.id)));
  router.post(
    `${E}/tareas-columnas/:id/mover`,
    guard,
    handle(200, "Columna movida.", (r) => tareas.moverColumna(r.params.ed, r.params.id, r.body)),
  );

  // Imagen con enlace firmado (sin token: va en <img src>).
  router.get("/ucday/tareas/imagenes/:id/:exp/:sig", (req: Request, res: Response) => {
    tareas
      .servirImagen(req.params.id, req.params.exp, req.params.sig)
      .then((f) => {
        const stream = fs.createReadStream(f.path);
        stream.on("open", () => {
          res.status(200).set(f.headers);
          stream.pipe(res);
        });
        stream.on("error", () => {
          if (!res.headersSent) {
            res.set("Cache-Control", "private, no-store");
            ErrorResponse(res, new CodedError(ERROR_CODES.UDY_TAR_NOT_FOUND, "La imagen no existe.", 404));
          } else res.destroy();
        });
      })
      .catch((error) => {
        res.set("Cache-Control", "private, no-store");
        res.set("Referrer-Policy", "no-referrer");
        ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));
      });
  });

  // Base de conocimiento
  router.get(`${E}/conocimiento`, guard, handle(200, "Base de conocimiento obtenida", (r) => kb.ver(r.params.ed)));
  router.put(`${E}/conocimiento/texto`, guard, handle(200, "Contexto guardado.", (r) => kb.guardarTexto(r.params.ed, r.body)));
  router.post(
    `${E}/conocimiento/archivos`,
    guard,
    uploader(KB_ARCHIVO_MAX_BYTES, "El archivo supera los 12 MB.", ERROR_CODES.UDY_KB_TOO_LARGE),
    handle(201, "Archivo agregado.", (r) => kb.subir(r.params.ed, fileOf(r))),
  );
  router.delete(
    `${E}/conocimiento/archivos/:id`,
    guard,
    handle(200, "Archivo eliminado de la base de conocimiento.", (r) => kb.borrar(r.params.ed, r.params.id)),
  );

  // Asistente IA
  router.get("/ucday/asistente/estado", guard, handle(200, "Estado del asistente", () => asistente.estado()));
  router.post(`${E}/asistente`, guard, handle(200, "Respuesta del asistente", (r) => asistente.preguntar(r.params.ed, r.body, actorOf(r))));

  return router;
};

const getUcdayTareasRoutes = (dependencyManager: DependencyManager): Router => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const secret = String(configs.secret_key ?? "");
  return buildUcdayTareasRouter(
    jwtValidator as unknown as RequestHandler,
    TareasService(TareasRepository(), TareasDisco(), { secret }),
    ConocimientoService(ConocimientoRepository()),
    AsistenteService(AsistenteRepository(), claudeLlamar),
  );
};

export default getUcdayTareasRoutes;
