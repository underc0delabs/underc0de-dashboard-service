import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { ForumViewer, IForumBrowseService } from "../core/forumBrowseService.js";
import type { MyTopicsAuth, MyTopicsPage } from "../core/myTopics.js";
import type { MyForumStats } from "../core/myForumStats.js";

/**
 * Errores propios (validación, 404, foro no configurado) salen con su código; cualquier
 * otro (SQL, timeout, red) se loguea y el cliente solo ve "foro no disponible".
 */
const fail = (res: Response, error: unknown) => {
  if (error instanceof CodedError) return ErrorResponse(res, error);
  const detail = (error as any)?.code ?? (error instanceof Error ? error.message : String(error));
  console.error("[ForumBrowse]", String(detail).slice(0, 300));
  return ErrorResponse(
    res,
    new CodedError(ERROR_CODES.FRM_UNAVAILABLE, "El foro no está disponible en este momento", 503),
  );
};

const query = (req: Request) => (req.query ?? {}) as Record<string, unknown>;

export const ForumBrowseControllers = (
  service: IForumBrowseService,
  viewerOf: (req: Request) => Promise<ForumViewer> = async () => ({ pro: false }),
  myTopicsOf?: (
    auth: MyTopicsAuth | undefined,
    query: Record<string, unknown>,
    viewer?: ForumViewer,
  ) => Promise<MyTopicsPage>,
  myStatsOf?: (auth: MyTopicsAuth | undefined) => Promise<MyForumStats>,
) => ({
  boards(req: Request, res: Response) {
    viewerOf(req)
      .then((viewer) => service.boards(viewer))
      .then((result) => SuccessResponse(res, 200, "Secciones del foro", result))
      .catch((e) => fail(res, e));
  },

  search(req: Request, res: Response) {
    viewerOf(req)
      .then((viewer) => service.search(query(req), viewer))
      .then((result) => SuccessResponse(res, 200, "Resultados de la búsqueda", result))
      .catch((e) => fail(res, e));
  },

  topics(req: Request, res: Response) {
    viewerOf(req)
      .then((viewer) => service.topics(query(req), viewer))
      .then((result) => SuccessResponse(res, 200, "Temas del foro", result))
      .catch((e) => fail(res, e));
  },

  topic(req: Request, res: Response) {
    viewerOf(req)
      .then((viewer) => service.topic(req.params.topicId, query(req), viewer))
      .then((result) => SuccessResponse(res, 200, "Tema del foro", result))
      .catch((e) => fail(res, e));
  },

  /** Temas que abrió el usuario del token (sin parámetros de usuario). */
  myTopics(req: Request, res: Response) {
    if (!myTopicsOf) return fail(res, new CodedError(ERROR_CODES.FRM_UNAVAILABLE, "No disponible", 503));
    viewerOf(req)
      .then((viewer) => myTopicsOf((req as any).auth, query(req), viewer))
      .then((result) => SuccessResponse(res, 200, "Tus temas del foro", result))
      .catch((e) => fail(res, e));
  },

  /** Estadísticas del foro del usuario del token (credencial). Sin parámetros de usuario. */
  myStats(req: Request, res: Response) {
    if (!myStatsOf) return fail(res, new CodedError(ERROR_CODES.FRM_UNAVAILABLE, "No disponible", 503));
    myStatsOf((req as any).auth)
      .then((result) => SuccessResponse(res, 200, "Tus estadísticas del foro", result))
      .catch((e) => fail(res, e));
  },
});
