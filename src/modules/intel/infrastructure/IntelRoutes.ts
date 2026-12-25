import { Request, RequestHandler, Response, Router, type NextFunction } from "express";
import type { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requirePanelAccess } from "../../../middlewares/RequirePanelAccess.js";
import { hasPermission } from "../../../middlewares/panelRoutePermissions.js";
import { clientIp } from "../../../middlewares/clientIp.js";
import { createSimpleWindowRateLimiter } from "../../../middlewares/simpleApiRateLimiter.js";
import { intelConfig } from "../core/config.js";
import { esErrorMostrable, IntelError, textoError } from "../core/errores.js";
import { auditar, type IntelActor } from "./auditoria.js";
import { cacheVaciar } from "./cache.js";
import { dbOne } from "./db.js";
import { miTokenCrear, miTokenRevocar, misTokensListar } from "./mcp/misTokens.js";
import { puente } from "./puente.js";
import { SECCIONES } from "./secciones/index.js";
import { textoDe, unoDe, type SeccionCtx } from "./secciones/tipos.js";
import { vivoDatos } from "./vivo.js";

/**
 * Underc0de Intelligence en el panel (antes intel.php, solo admin). Admin o cuentas del panel con
 * el permiso de cada página ("intel-<sección>"; ver panelRoutePermissions.ts).
 *
 *   GET  /gestion/intel/s/:seccion            datos de una sección (?p=&desde=&hasta=&… según la sección)
 *   POST /gestion/intel/s/:seccion/:accion    acción de una sección (aprobar, encolar, publicar…)
 *   GET  /gestion/intel/vivo                  tarjeta "Ahora mismo" (se refresca cada minuto)
 *   POST /gestion/intel/cache/vaciar          volver a consultar el foro y Google
 *   POST /gestion/intel/puente/probar         probar la conexión con el puente del foro
 *   POST /gestion/intel/exportacion           registra en la auditoría una exportación CSV/JSON del panel
 *   GET/POST /gestion/intel/mis-tokens         tokens MCP propios ("Mi perfil", cualquier cuenta del panel)
 *   DELETE   /gestion/intel/mis-tokens/:id     revocar uno propio
 *
 * El servidor MCP (/gestion/intel/mcp) usa tokens propios: ver mcp/McpRoutes.ts.
 */
export type ActorResolver = (req: Request) => Promise<IntelActor>;

/** Admin del panel → actor de la auditoría (id + usuario o email, como `usuario` del PHP). */
export const resolverActorPanel: ActorResolver = async (req) => {
  const id = Number((req as any).auth?.id);
  const fila = Number.isSafeInteger(id)
    ? await dbOne<{ username: string | null; email: string | null; name: string | null }>(
        `SELECT username, email, name FROM "AdminUsers" WHERE id = :id`,
        { id },
      )
    : null;
  return {
    id: Number.isSafeInteger(id) ? id : null,
    usuario: String(fila?.username || fila?.email || fila?.name || `admin#${id}`).slice(0, 50),
    ip: clientIp(req),
  };
};

const moduloHabilitado = (_req: Request, res: Response, next: NextFunction) => {
  if (intelConfig.habilitado()) return next();
  return ErrorResponse(res, new CodedError(ERROR_CODES.INT_DISABLED, "El módulo Underc0de Intelligence está desactivado.", 404));
};

const objeto = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export const buildIntelRouter = (auth: RequestHandler, resolverActor: ActorResolver = resolverActorPanel): Router => {
  const router = Router();
  const guard = [auth, requirePanelAccess, moduloHabilitado];

  const handle =
    (msg: string, fn: (req: Request, actor: IntelActor) => Promise<unknown>) => (req: Request, res: Response) => {
      res.set("Cache-Control", "private, no-store");
      resolverActor(req)
        .then((actor) => fn(req, actor))
        .then((result) => SuccessResponse(res, 200, msg, result))
        .catch((error) => {
          if (esErrorMostrable(error) && !(error instanceof IntelError)) {
            return ErrorResponse(res, new IntelError(error.message));
          }
          return ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));
        });
    };

  const ctxDe = (req: Request, actor: IntelActor): SeccionCtx => ({ query: objeto(req.query), body: objeto(req.body), actor });

  router.get(
    "/gestion/intel/s/:seccion",
    guard,
    handle("Sección obtenida", async (req, actor) => {
      const s = SECCIONES[String(req.params.seccion)];
      if (!s) throw new IntelError("Sección desconocida.", 404, ERROR_CODES.INT_UNKNOWN_SECTION);
      return s.cargar(ctxDe(req, actor));
    }),
  );

  router.post(
    "/gestion/intel/s/:seccion/:accion",
    guard,
    handle("Acción realizada", async (req, actor) => {
      const s = SECCIONES[String(req.params.seccion)];
      const accion = String(req.params.accion);
      const fn = s?.acciones && Object.prototype.hasOwnProperty.call(s.acciones, accion) ? s.acciones[accion] : undefined;
      if (!fn) throw new IntelError("Acción desconocida.", 404, ERROR_CODES.INT_UNKNOWN_SECTION);
      // Con solo "Plan del mes" (sin "Agentes") se puede lanzar únicamente el informe de mejora.
      if (
        String(req.params.seccion) === "agentes" &&
        !hasPermission((req as any).auth, "intel-agentes") &&
        objeto(req.body).tarea !== "informe-mejora"
      ) {
        throw new IntelError("Tu cuenta no tiene permiso para esta sección", 403, ERROR_CODES.AUTH_ROLE_FORBIDDEN);
      }
      return fn(ctxDe(req, actor));
    }),
  );

  router.get(
    "/gestion/intel/vivo",
    guard,
    handle("Datos en vivo", () => vivoDatos()),
  );

  router.post(
    "/gestion/intel/cache/vaciar",
    guard,
    handle("Caché vaciada", async (req, actor) => {
      await cacheVaciar();
      await auditar(actor, "vaciar_cache", `desde ${textoDe(objeto(req.body).seccion, 40) || "panel"}`);
      return { mensaje: "Datos actualizados desde el foro." };
    }),
  );

  router.post(
    "/gestion/intel/puente/probar",
    guard,
    handle("Conexión probada", async (_req, actor) => {
      const r = await puente("salud");
      await auditar(actor, "probar_conexion", r.ok ? "ok" : `error: ${r.error}`);
      return r.ok
        ? { tipo: "ok", mensaje: "Conexión con el foro verificada." }
        : { tipo: "error", mensaje: textoError(String(r.error)), error: r.error };
    }),
  );

  router.post(
    "/gestion/intel/exportacion",
    guard,
    handle("Exportación registrada", async (req, actor) => {
      const b = objeto(req.body);
      const nombre = textoDe(b.nombre, 80).replace(/[^a-z0-9_-]/gi, "_") || "intel";
      const formato = unoDe(b.formato, ["csv", "json"] as const, "csv");
      const filas = Math.max(0, Math.min(1_000_000, Math.floor(Number(b.filas) || 0)));
      await auditar(actor, "exportar", `${nombre}.${formato} (${filas} filas)`);
      return { ok: true };
    }),
  );

  // Tokens MCP personales: cada cuenta solo los suyos (la acción filtra por la cuenta del JWT).
  router.get(
    "/gestion/intel/mis-tokens",
    guard,
    handle("Tokens obtenidos", (_req, actor) => misTokensListar(actor)),
  );
  // Crear un token pide la contraseña: límite por cuenta y por IP para que una sesión robada no sirva
  // para adivinarla (igual que cambiar la contraseña en /admin-users/:id).
  const crearTokenPorCuenta = createSimpleWindowRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    code: ERROR_CODES.AUTH_RATE_LIMITED,
    key: (req) => `mcp-token-crear:${String((req as any).auth?.id ?? clientIp(req))}`,
  });
  const crearTokenPorIp = createSimpleWindowRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    code: ERROR_CODES.AUTH_RATE_LIMITED,
    key: (req) => `mcp-token-crear-ip:${clientIp(req)}`,
  });
  router.post(
    "/gestion/intel/mis-tokens",
    [auth, requirePanelAccess, crearTokenPorIp, crearTokenPorCuenta, moduloHabilitado],
    handle("Token creado", (req, actor) => miTokenCrear(objeto(req.body), actor)),
  );
  router.delete(
    "/gestion/intel/mis-tokens/:id",
    guard,
    handle("Token revocado", (req, actor) => miTokenRevocar(req.params.id, actor)),
  );

  return router;
};

const getIntelRoutes = (dependencyManager: DependencyManager): Router => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  return buildIntelRouter(jwtValidator as unknown as RequestHandler);
};

export default getIntelRoutes;
