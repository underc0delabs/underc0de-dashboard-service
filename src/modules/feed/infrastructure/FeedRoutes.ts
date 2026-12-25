import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import multer from "multer";
import type { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { ERROR_CODES } from "../../../helpers/errorCodes.js";
import { clientIp } from "../../../middlewares/clientIp.js";
import { jwtOrAppKeyAuth } from "../../../middlewares/JwtOrAppKeyAuth.js";
import type { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireAdmin } from "../../../middlewares/RequireAdmin.js";
import { requirePanelAccess } from "../../../middlewares/RequirePanelAccess.js";
import { requireFeedModerator } from "../../../middlewares/RequireFeedModerator.js";
import { createSimpleWindowRateLimiter } from "../../../middlewares/simpleApiRateLimiter.js";
import { getActorId } from "../../connections/infrastructure/controllers/ConnectionControllers.js";
import type { INotificationDispatcher } from "../../notifications/core/NotificationDispatcher.js";
import { FeedError } from "../core/feedErrors.js";
import { FeedNotifier } from "../core/feedNotifier.js";
import { FeedService, type IFeedService } from "../core/feedService.js";
import { MAX_IMAGE_BYTES } from "../core/images/imageSniff.js";
import { ImgurClient } from "../core/images/imgurClient.js";
import { LinkPreviewService } from "../core/linkPreview/linkPreviewService.js";
import { parsePreviewId, PreviewImageService, type IPreviewImageService } from "../core/linkPreview/previewImage.js";
import { FeedLinkPreviewStore, FeedPreviewImageStore, FeedRepository } from "./feedRepository.js";

/**
 * Feed social (documentacion/contrato-feed.md). Rutas de la app con JWT y del panel
 * con requireAdmin. Toda la identidad sale del token (getActorId), nunca del body.
 */

const HOUR = 60 * 60_000;
const MINUTE = 60_000;

const actorOf = (req: Request): number | null => {
  const id = getActorId(req);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** Límite por usuario (clave = userId del token) con el código UC-FEED-429. */
const userLimiter = (name: string, windowMs: number, max: number) =>
  createSimpleWindowRateLimiter({
    windowMs,
    max,
    code: ERROR_CODES.FEED_RATE_LIMITED,
    key: (req) => {
      const id = actorOf(req);
      return `${id ? `u:${id}` : `ip:${clientIp(req)}`}|feed-${name}`;
    },
  });

const sendError = (res: Response, error: unknown) => {
  const err = error instanceof Error ? error : new Error(String(error));
  if (err instanceof FeedError && err.extra) {
    // UC-FEED-403 lleva `until` (fecha de fin de la suspensión o null si es indefinida).
    res.status(err.status).json({
      status: err.status,
      success: false,
      msg: err.message,
      code: err.code,
      ...err.extra,
      result: err.extra,
      pagination: null,
    });
    return;
  }
  ErrorResponse(res, err);
};

type Handler = (actorId: number, req: Request) => Promise<unknown>;

const appHandler = (fn: Handler, msg: string, okStatus = 200): RequestHandler => (req, res) => {
  const actorId = actorOf(req);
  res.set("Cache-Control", "private, no-store");
  if (actorId === null) {
    res.status(401).json({ status: 401, success: false, msg: "Sesión inválida", code: ERROR_CODES.AUTH_INVALID_TOKEN });
    return;
  }
  fn(actorId, req)
    .then((result) => SuccessResponse(res, okStatus, msg, result))
    .catch((error) => sendError(res, error));
};

/** Panel: el id del admin (AdminUsers) solo si el token es del panel; con él se audita. */
const adminIdOf = (req: Request): number | null => {
  const auth = (req as { auth?: { id?: unknown; isDashboardUser?: boolean } }).auth;
  const id = Number(auth?.id);
  return auth?.isDashboardUser && Number.isSafeInteger(id) && id > 0 ? id : null;
};

const adminHandler = (fn: (adminId: number | null, req: Request) => Promise<unknown>, msg: string): RequestHandler => (req, res) => {
  res.set("Cache-Control", "private, no-store");
  fn(adminIdOf(req), req)
    .then((result) => SuccessResponse(res, 200, msg, result))
    .catch((error) => sendError(res, error));
};

/** multer en memoria: un solo archivo "image" de hasta 10 MB; el nombre del cliente no se usa. */
const imageUpload = (() => {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 5, parts: 6, fieldSize: 1024 },
  }).single("image");
  return (req: Request, res: Response, next: NextFunction) => {
    upload(req, res, (error: unknown) => {
      if (!error) return next();
      const code = (error as { code?: string })?.code;
      if (code === "LIMIT_FILE_SIZE") {
        return sendError(res, new FeedError(ERROR_CODES.FEED_IMAGE_TOO_LARGE, "La imagen supera 10 MB", 413));
      }
      return sendError(res, new FeedError(ERROR_CODES.FEED_INVALID_IMAGE, "Enviá una sola imagen en el campo image", 400));
    });
  };
})();

/**
 * GET /feed/link-previews/:id/image: el og:image de una vista previa servido por nosotros
 * (ver core/linkPreview/previewImage.ts). Público a propósito (el <Image> de RN no manda
 * el JWT), pero solo sirve imágenes de filas existentes de FeedLinkPreviews y ya
 * validadas por magic bytes: no es un proxy abierto. Límite por IP.
 */
export const previewImageHandler = (images: IPreviewImageService): RequestHandler => (req, res) => {
  // Aunque sea un 404, que nada de esta ruta se pueda interpretar como HTML o script.
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Security-Policy", "default-src 'none'");
  const notFound = () => {
    res.set("Cache-Control", "public, max-age=300");
    res.status(404).json({ status: 404, success: false, msg: "No encontrado", code: ERROR_CODES.FEED_NOT_FOUND, result: null });
  };
  const id = parsePreviewId(req.params.id);
  if (id === null) return notFound();
  images
    .get(id)
    .then((image) => {
      if (!image) return notFound();
      res.status(200);
      res.set("Content-Type", image.contentType);
      res.set("Content-Length", String(image.bytes.length));
      res.set("Cache-Control", "public, max-age=86400");
      res.set("Content-Disposition", "inline");
      res.end(image.bytes);
    })
    .catch(() => {
      res.set("Cache-Control", "no-store");
      res.status(503).json({ status: 503, success: false, msg: "No disponible", code: ERROR_CODES.FEED_NOT_FOUND, result: null });
    });
};

export const buildFeedRouter = (
  auth: RequestHandler,
  service: IFeedService,
  previewImages?: IPreviewImageService,
  isFeedModerator: (userId: number) => Promise<boolean> = async () => false,
): Router => {
  const router = Router();

  const reads = userLimiter("reads", MINUTE, 120);
  const posts = userLimiter("posts", HOUR, 10);
  const edits = userLimiter("edits", HOUR, 30);
  const comments = userLimiter("comments", HOUR, 60);
  const images = userLimiter("images", HOUR, 20);
  const previews = userLimiter("preview", MINUTE, 30);
  const reports = userLimiter("reports", HOUR, 20);
  const reactions = userLimiter("reactions", MINUTE, 120);
  const search = userLimiter("search", MINUTE, 60);

  // ---------- público (sin token) ----------
  if (previewImages) {
    const perIp = createSimpleWindowRateLimiter({
      windowMs: MINUTE,
      max: 120,
      code: ERROR_CODES.FEED_RATE_LIMITED,
      key: (req) => `ip:${clientIp(req)}|feed-preview-image`,
    });
    router.get("/feed/link-previews/:id/image", perIp, previewImageHandler(previewImages));
  }

  // ---------- app ----------
  router.get("/feed", auth, reads, appHandler((id, req) => service.feed(id, req.query), "Feed"));
  router.get("/feed/viewer", auth, reads, appHandler((id) => service.viewerInfo(id), "Permisos en el feed"));
  router.get("/feed/users/search", auth, search, appHandler((id, req) => service.searchUsers(id, req.query.q), "Usuarios"));
  router.get(
    "/feed/users/:userId/posts",
    auth,
    reads,
    appHandler((id, req) => service.userPosts(id, req.params.userId, req.query), "Publicaciones"),
  );
  router.get(
    "/feed/hashtags/:tag",
    auth,
    reads,
    appHandler((id, req) => service.hashtagPosts(id, req.params.tag, req.query), "Publicaciones"),
  );
  router.get("/feed/posts/:id", auth, reads, appHandler((id, req) => service.getPost(id, req.params.id), "Publicación"));

  router.post(
    "/feed/images",
    auth,
    images,
    imageUpload,
    appHandler((id, req) => service.uploadImage(id, (req as { file?: { buffer: Buffer; size: number } }).file), "Imagen subida", 201),
  );
  router.post("/feed/link-preview", auth, previews, appHandler((id, req) => service.linkPreview(id, req.body), "Vista previa"));

  router.post("/feed/posts", auth, posts, appHandler((id, req) => service.createPost(id, req.body), "Publicado", 201));
  router.patch("/feed/posts/:id", auth, edits, appHandler((id, req) => service.editPost(id, req.params.id, req.body), "Publicación editada"));
  router.delete("/feed/posts/:id", auth, edits, appHandler((id, req) => service.deletePost(id, req.params.id), "Publicación borrada"));

  router.put("/feed/posts/:id/reaction", auth, reactions, appHandler((id, req) => service.react(id, req.params.id, req.body), "Reacción"));
  router.delete("/feed/posts/:id/reaction", auth, reactions, appHandler((id, req) => service.unreact(id, req.params.id), "Reacción quitada"));

  router.get("/feed/posts/:id/reactions", auth, reads, appHandler((id, req) => service.reactors(id, req.params.id, req.query), "Reacciones"));
  router.get("/feed/posts/:id/comments", auth, reads, appHandler((id, req) => service.comments(id, req.params.id, req.query), "Comentarios"));
  router.get("/feed/comments/:id/replies", auth, reads, appHandler((id, req) => service.replies(id, req.params.id, req.query), "Respuestas"));
  router.post(
    "/feed/posts/:id/comments",
    auth,
    comments,
    appHandler((id, req) => service.createComment(id, req.params.id, req.body), "Comentario publicado", 201),
  );
  router.patch("/feed/comments/:id", auth, edits, appHandler((id, req) => service.editComment(id, req.params.id, req.body), "Comentario editado"));
  router.delete("/feed/comments/:id", auth, edits, appHandler((id, req) => service.deleteComment(id, req.params.id), "Comentario borrado"));

  router.post("/feed/posts/:id/pin", auth, edits, appHandler((id, req) => service.pin(id, req.params.id), "Fijada en tu perfil"));
  router.delete("/feed/posts/:id/pin", auth, edits, appHandler((id, req) => service.unpin(id, req.params.id), "Desfijada"));

  router.post("/feed/reports", auth, reports, (req, res) => {
    const actorId = actorOf(req);
    if (actorId === null) {
      res.status(401).json({ status: 401, success: false, msg: "Sesión inválida", code: ERROR_CODES.AUTH_INVALID_TOKEN });
      return;
    }
    service
      .report(actorId, req.body)
      .then((created) =>
        created
          ? SuccessResponse(res, 201, "Reporte enviado", { reported: true })
          : SuccessResponse(res, 200, "Ya lo habías reportado", { reported: true, alreadyReported: true }),
      )
      .catch((error) => sendError(res, error));
  });

  // ---------- moderadores del feed (app) ----------
  // Límite antes del chequeo de rol: también frena a quien pruebe las rutas sin serlo.
  // El servicio vuelve a validar el rol (moderatorFor) además del middleware.
  const mod = [auth, userLimiter("mod", HOUR, 60), requireFeedModerator(isFeedModerator)];
  router.patch("/feed/mod/posts/:id", mod, appHandler((id, req) => service.mod.editPost(id, req.params.id, req.body), "Publicación moderada"));
  router.delete("/feed/mod/posts/:id", mod, appHandler((id, req) => service.mod.deletePost(id, req.params.id), "Publicación borrada por moderación"));
  router.patch("/feed/mod/comments/:id", mod, appHandler((id, req) => service.mod.editComment(id, req.params.id, req.body), "Comentario moderado"));
  router.delete(
    "/feed/mod/comments/:id",
    mod,
    appHandler((id, req) => service.mod.deleteComment(id, req.params.id), "Comentario borrado por moderación"),
  );

  // ---------- panel ----------
  const admin = [auth, requireAdmin];
  const a = service.admin;
  router.get("/feed/admin/reports/summary", admin, adminHandler(() => a.reportsSummary(), "Resumen de denuncias"));
  router.get("/feed/admin/reports", admin, adminHandler((_, req) => a.reports(req.query), "Reportes"));
  router.post("/feed/admin/reports/dismiss-target", admin, adminHandler((adminId, req) => a.dismissTarget(adminId, req.body), "Reportes descartados"));
  router.post("/feed/admin/reports/:id/dismiss", admin, adminHandler((adminId, req) => a.dismissReport(adminId, req.params.id), "Reporte descartado"));
  router.get("/feed/admin/posts", admin, adminHandler((_, req) => a.posts(req.query), "Publicaciones"));
  for (const action of ["hide", "restore", "delete"] as const) {
    router.post(`/feed/admin/posts/:id/${action}`, admin, adminHandler((adminId, req) => a.setPostStatus(adminId, req.params.id, action), "Publicación actualizada"));
    router.post(
      `/feed/admin/comments/:id/${action}`,
      admin,
      adminHandler((adminId, req) => a.setCommentStatus(adminId, req.params.id, action), "Comentario actualizado"),
    );
  }
  router.patch("/feed/admin/posts/:id", admin, adminHandler((adminId, req) => a.editPost(adminId, req.params.id, req.body), "Publicación editada"));
  router.patch("/feed/admin/comments/:id", admin, adminHandler((adminId, req) => a.editComment(adminId, req.params.id, req.body), "Comentario editado"));
  router.post("/feed/admin/posts/:id/global-pin", admin, adminHandler((adminId, req) => a.globalPin(adminId, req.params.id, true), "Fijada arriba del feed"));
  router.delete("/feed/admin/posts/:id/global-pin", admin, adminHandler((adminId, req) => a.globalPin(adminId, req.params.id, false), "Desfijada"));
  router.get("/feed/admin/bans", admin, adminHandler((_, req) => a.bans(req.query), "Suspensiones"));
  router.post("/feed/admin/bans", admin, adminHandler((adminId, req) => a.createBan(adminId, req.body), "Usuario suspendido"));
  // Ver: editores y admins. Dar o quitar el rol: solo rol Admin (es dar permisos a otra persona).
  router.get("/feed/admin/moderators", admin, adminHandler(() => a.moderators(), "Moderadores del feed"));
  router.post("/feed/admin/moderators", [auth, requirePanelAccess], adminHandler((adminId, req) => a.addModerator(adminId, req.body), "Moderador agregado"));
  router.delete(
    "/feed/admin/moderators/:userId",
    [auth, requirePanelAccess],
    adminHandler((adminId, req) => a.removeModerator(adminId, req.params.userId), "Moderador quitado"),
  );
  router.get("/feed/admin/moderation-log", admin, adminHandler((_, req) => a.moderationLog(req.query), "Historial de moderación"));
  router.post("/feed/admin/bans/:id/lift", admin, adminHandler((adminId, req) => a.liftBan(adminId, req.params.id), "Suspensión levantada"));

  return router;
};

const getFeedRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const dispatcher = dependencyManager.resolve("notificationDispatcher") as INotificationDispatcher;
  const repo = FeedRepository();
  const service = FeedService({
    repo,
    previews: LinkPreviewService(FeedLinkPreviewStore()),
    imgur: ImgurClient(),
    notifier: FeedNotifier({
      dispatch: (request) => dispatcher.dispatch(request),
      isBlockedBetween: (x, y) => repo.isBlockedBetween(x, y),
    }),
  });
  return buildFeedRouter(
    jwtOrAppKeyAuth(jwtValidator) as unknown as RequestHandler,
    service,
    PreviewImageService(FeedPreviewImageStore()),
    (userId) => repo.isFeedModerator(userId),
  );
};

export default getFeedRoutes;
