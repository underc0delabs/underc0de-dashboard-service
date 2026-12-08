import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { IForumLibraryService } from "../../core/forumLibraryService.js";
import { ForumLibraryKind } from "../repository/ForumLibraryRepository.js";

const actorId = (req: Request): number => Number((req as any).auth?.id);

const fail = (res: Response, error: unknown) =>
  ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));

export const ForumLibraryControllers = (service: IForumLibraryService) => {
  const requireActor = (req: Request, res: Response): number | null => {
    const id = actorId(req);
    if (!Number.isFinite(id) || id <= 0) {
      ErrorResponse(res, new Error("No autorizado"), 401);
      return null;
    }
    return id;
  };

  const list = (kind: ForumLibraryKind) => (req: Request, res: Response) => {
    const userId = requireActor(req, res);
    if (userId == null) return;
    service
      .list(kind, userId)
      .then((items) => SuccessResponse(res, 200, "Temas obtenidos", items))
      .catch((e) => fail(res, e));
  };

  const add = (kind: ForumLibraryKind) => (req: Request, res: Response) => {
    const userId = requireActor(req, res);
    if (userId == null) return;
    service
      .add(kind, userId, req.body)
      .then((item) =>
        SuccessResponse(
          res,
          200,
          kind === "saved" ? "Tema guardado" : "Ahora seguís este tema",
          item,
        ),
      )
      .catch((e) => fail(res, e));
  };

  const remove = (kind: ForumLibraryKind) => (req: Request, res: Response) => {
    const userId = requireActor(req, res);
    if (userId == null) return;
    service
      .remove(kind, userId, req.params.topicId)
      .then((result) =>
        SuccessResponse(
          res,
          200,
          kind === "saved" ? "Tema quitado de guardados" : "Dejaste de seguir el tema",
          result,
        ),
      )
      .catch((e) => fail(res, e));
  };

  return {
    listSaved: list("saved"),
    addSaved: add("saved"),
    removeSaved: remove("saved"),
    listFollowing: list("following"),
    addFollowing: add("following"),
    removeFollowing: remove("following"),

    topicStatus(req: Request, res: Response) {
      const userId = requireActor(req, res);
      if (userId == null) return;
      service
        .topicStatus(userId, req.params.topicId)
        .then((status) => SuccessResponse(res, 200, "Estado del tema", status))
        .catch((e) => fail(res, e));
    },

    /** Formato compatible con /forum/list: { error, emsg: [...] } + personalized/interests. */
    forYou(req: Request, res: Response) {
      const userId = requireActor(req, res);
      if (userId == null) return;
      service
        .forYou(userId, req.query.limit)
        .then((feed) => res.status(200).json({ error: false, ...feed }))
        .catch((error) => {
          const message = error instanceof Error ? error.message : "Forum for-you failed";
          // Errores de validación propios con su status; el resto es el foro caído.
          if ((error as any)?.status && (error as any).status < 500) return fail(res, error);
          console.error("[ForumForYou]", message);
          res.status(502).json({ error: true, ecode: 502, emsg: "No se pudo cargar el foro" });
        });
    },

    /** Para el job de push: qué seguidores tienen respuestas nuevas. */
    followedTopicReplies(req: Request, res: Response) {
      const acknowledge = String(req.query.acknowledge ?? "") === "1";
      service
        .collectFollowedTopicReplyEvents({ acknowledge })
        .then((events) =>
          SuccessResponse(res, 200, "Respuestas nuevas en temas seguidos", events),
        )
        .catch((e) => fail(res, e));
    },
  };
};
