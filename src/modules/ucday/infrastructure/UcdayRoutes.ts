import fs from "fs";
import axios from "axios";
import multer from "multer";
import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import type { DependencyManager } from "../../../dependencyManager.js";
import configs from "../../../configs.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireUcday, requireUcdayAdmin } from "../../../middlewares/RequireUcday.js";
import { createSimpleWindowRateLimiter } from "../../../middlewares/simpleApiRateLimiter.js";
import { IMAGEN_MAX_BYTES, type ImagenSubida } from "../core/domain/archivos.js";
import { UcdayService, type IUcdayService } from "../core/ucdayService.js";
import { UcdayArchivosDisco } from "./ucdayArchivos.js";
import { UcdayRepository, listarEventosParaVincular } from "./ucdayRepository.js";

/**
 * Underc0de Day (antes underc0deday.com/backoffice). Admin, rol UcDay y cuentas con accesoUcday.
 * El rol UcDay solo llega acá (confinamiento en el jwtValidator).
 *
 *   GET    /ucday/meta                                  módulos, campos, ayudas y grupos (forms del panel)
 *   GET    /ucday/ediciones                             POST /ucday/ediciones {nombre, anio, fecha_evento, event_id, cotizacion_dolar,
 *                                                         copiarDe, copiar: {catalogos, empresas, staff}}
 *   GET    /ucday/ediciones/:ed                         PATCH (nombre, año, fecha, evento) · DELETE (solo Admin, edición vacía)
 *   GET    /ucday/eventos                               eventos de la app/gestión para vincular a una edición
 *   GET    /ucday/ediciones/:ed/dashboard
 *   GET    /ucday/ediciones/:ed/opciones?excluirEmpresa=  selectores (áreas con disponibilidad, precios, empresas amigas)
 *   GET    /ucday/ediciones/:ed/datos/:entidad?q=&f_<campo>=&sort=&dir=&page=&perPage=
 *   GET    /ucday/ediciones/:ed/datos/:entidad/exportar[?filtrado=1&…]   → {nombre, headers, filas}
 *   GET    /ucday/ediciones/:ed/datos/:entidad/sugerencias?campo=        autocompletar de filtros
 *   POST   /ucday/ediciones/:ed/datos/:entidad/importar {filas: [[…]]}   empresas y asistentes
 *   GET    /ucday/plantillas/:entidad                                     → {nombre, headers}
 *   GET|PATCH|DELETE /ucday/ediciones/:ed/datos/:entidad/:id ; POST /ucday/ediciones/:ed/datos/:entidad
 *          (empresas: multipart con `logo` y `logo_remove`)
 *   GET    /ucday/ediciones/:ed/datos/empresas/:id/logo/enlace           enlace firmado (10-15 min)
 *   GET    /ucday/archivos/:tipo/:id/:exp/:sig                            sirve la imagen (sin token: la firma autoriza)
 *   GET    /ucday/comparativo                            todas las ediciones lado a lado (hub y Comparativo)
 *   GET    /ucday/ediciones/:ed/traer/:entidad?desde=&q= empresas|staff de otra edición (ya_esta = no se duplica)
 *   POST   /ucday/ediciones/:ed/traer/:entidad {desde, ids[] | todos}   copia SOLO a :ed
 *   GET    /ucday/dolar · PUT /ucday/dolar {modo, tipo, cotizacion} · POST /ucday/dolar/refrescar
 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMAGEN_MAX_BYTES, files: 1, fields: 60, fieldSize: 100 * 1024, parts: 70 },
});

const logoUpload: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  upload.single("logo")(req, res, (err: unknown) => {
    if (!err) return next();
    const e = err as { code?: string };
    res.set("Cache-Control", "private, no-store");
    const msg =
      e.code === "LIMIT_FILE_SIZE"
        ? "«Logo»: la imagen supera los 3 MB."
        : e.code === "LIMIT_UNEXPECTED_FILE" || e.code === "LIMIT_FILE_COUNT"
          ? "Se envió un archivo que esta sección no acepta."
          : "No se pudo subir «Logo».";
    return ErrorResponse(res, new CodedError(ERROR_CODES.UDY_BAD_IMAGE, msg, 400));
  });
};

const filesOf = (req: Request): { logo?: ImagenSubida } => {
  const f = (req as any).file as Express.Multer.File | undefined;
  return f ? { logo: { originalname: f.originalname, size: f.size, buffer: f.buffer } } : {};
};

export const buildUcdayRouter = (
  auth: RequestHandler,
  service: IUcdayService,
  eventos: (q: unknown) => Promise<unknown> = async () => [],
): Router => {
  const router = Router();
  const guard = [auth, requireUcday];
  const P = "/ucday/ediciones/:ed";
  const D = `${P}/datos/:entidad`;

  const handle =
    (status: number, msg: string, fn: (req: Request) => Promise<unknown> | unknown) => (req: Request, res: Response) => {
      res.set("Cache-Control", "private, no-store");
      Promise.resolve()
        .then(() => fn(req))
        .then((result: any) => {
          if (result && typeof result === "object" && "rows" in result && "pagination" in result) {
            return SuccessResponse(res, status, msg, result.rows, result.pagination);
          }
          return SuccessResponse(res, status, msg, result);
        })
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  const dolarLimiter = createSimpleWindowRateLimiter({
    windowMs: 10 * 60 * 1000,
    max: 30,
    code: ERROR_CODES.AUTH_RATE_LIMITED,
    key: (req) => `ucday-dolar:${String((req as any).auth?.id ?? "")}`,
  });

  router.get("/ucday/meta", guard, handle(200, "Módulos", () => service.meta()));

  // Ediciones
  router.get("/ucday/ediciones", guard, handle(200, "Ediciones", () => service.listEdiciones()));
  router.post("/ucday/ediciones", guard, handle(201, "Edición creada.", (req) => service.createEdicion(req.body)));
  router.get(P, guard, handle(200, "Edición", (req) => service.getEdicion(req.params.ed)));
  router.patch(P, guard, handle(200, "Edición actualizada.", (req) => service.updateEdicion(req.params.ed, req.body)));
  router.delete(P, [...guard, requireUcdayAdmin], handle(200, "Edición eliminada.", (req) => service.deleteEdicion(req.params.ed)));
  router.get("/ucday/eventos", guard, handle(200, "Eventos", (req) => eventos(req.query.q)));

  // Multi-edición (E3): comparativo de todas las ediciones y "Traer de otra edición" (empresas, staff).
  // Copiar a una edición pide lo mismo que crear filas en ella (guard).
  router.get("/ucday/comparativo", guard, handle(200, "Comparativo", () => service.comparativo()));
  router.get(`${P}/traer/:entidad`, guard, handle(200, "Registros de otra edición", (req) => service.candidatosCopia(req.params.ed, req.params.entidad, req.query)));
  router.post(`${P}/traer/:entidad`, guard, handle(200, "Copiado.", (req) => service.traer(req.params.ed, req.params.entidad, req.body)));

  router.get(`${P}/dashboard`, guard, handle(200, "Dashboard", (req) => service.dashboard(req.params.ed)));
  router.get(`${P}/opciones`, guard, handle(200, "Opciones", (req) => service.opciones(req.params.ed, req.query)));

  // Logo (antes que /:id para no confundirlo)
  router.get(
    `${P}/datos/empresas/:id/logo/enlace`,
    guard,
    handle(200, "Enlace generado", (req) => service.enlaceLogo(req.params.ed, req.params.id)),
  );

  // Export / import / sugerencias
  router.get(`${D}/exportar`, guard, handle(200, "Exportación", (req) => service.exportar(req.params.ed, req.params.entidad, req.query)));
  router.get(
    `${D}/sugerencias`,
    guard,
    handle(200, "Sugerencias", (req) => service.sugerencias(req.params.ed, req.params.entidad, req.query.campo)),
  );
  router.post(`${D}/importar`, guard, handle(200, "Importación finalizada", (req) => service.importar(req.params.ed, req.params.entidad, req.body)));
  router.get("/ucday/plantillas/:entidad", guard, handle(200, "Plantilla", (req) => service.plantilla(req.params.entidad)));

  // CRUD
  router.get(D, guard, handle(200, "Registros", (req) => service.list(req.params.ed, req.params.entidad, req.query)));
  router.get(`${D}/:id`, guard, handle(200, "Registro", (req) => service.get(req.params.ed, req.params.entidad, req.params.id)));
  router.post(D, guard, logoUpload, handle(201, "Guardado.", (req) => service.create(req.params.ed, req.params.entidad, req.body, filesOf(req))));
  router.patch(
    `${D}/:id`,
    guard,
    logoUpload,
    handle(200, "Guardado.", (req) => service.update(req.params.ed, req.params.entidad, req.params.id, req.body, filesOf(req))),
  );
  router.delete(`${D}/:id`, guard, handle(200, "Eliminado.", (req) => service.remove(req.params.ed, req.params.entidad, req.params.id)));

  // Dólar (global)
  router.get("/ucday/dolar", guard, handle(200, "Cotización", () => service.dolar()));
  router.put("/ucday/dolar", [...guard, dolarLimiter], handle(200, "Configuración guardada.", (req) => service.guardarDolar(req.body)));
  router.post("/ucday/dolar/refrescar", [...guard, dolarLimiter], handle(200, "Cotización actualizada", () => service.refrescarDolar()));

  // Imagen con enlace firmado (sin token)
  router.get("/ucday/archivos/:tipo/:id/:exp/:sig", (req: Request, res: Response) => {
    service
      .servirArchivo(req.params.tipo, req.params.id, req.params.exp, req.params.sig)
      .then((f) => {
        const stream = fs.createReadStream(f.path);
        stream.on("open", () => {
          res.status(200).set(f.headers);
          stream.pipe(res);
        });
        stream.on("error", () => {
          if (!res.headersSent) {
            res.set("Cache-Control", "private, no-store");
            ErrorResponse(res, new CodedError(ERROR_CODES.UDY_NOT_FOUND, "Archivo no encontrado.", 404));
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

/** GET JSON para la cotización (como dolar_http_get: timeout ~4 s, TLS, 2 redirecciones, solo 2xx). */
export const httpGetJson = async (url: string): Promise<unknown | null> => {
  try {
    const r = await axios.get(url, {
      timeout: 4000,
      maxRedirects: 2,
      headers: { "User-Agent": "Underc0deDay-Backoffice/1.0", Accept: "application/json" },
      validateStatus: (s) => s >= 200 && s < 300,
      maxContentLength: 256 * 1024,
    });
    return r.data ?? null;
  } catch {
    return null;
  }
};

const getUcdayRoutes = (dependencyManager: DependencyManager): Router => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const secret = String(configs.secret_key ?? "");
  return buildUcdayRouter(
    jwtValidator as unknown as RequestHandler,
    UcdayService(UcdayRepository(), UcdayArchivosDisco(), { secret, httpGetJson }),
    listarEventosParaVincular,
  );
};

export default getUcdayRoutes;
