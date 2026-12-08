import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { UserNotActiveException } from "../../../users/core/exceptions/UserNotActiveException.js";
import { UserNotExistException } from "../../../users/core/exceptions/UserNotExistException.js";
import { IGamificationActions } from "../../core/actions/gamificationActionsProvider.js";

/** Header opcional con el JWT del foro del usuario (para las insignias y el nivel del foro). */
export const FORUM_TOKEN_HEADER = "x-forum-token";

const getAuthUserId = (req: Request): number | null => {
  const auth = (req as { auth?: { id?: string | number; isDashboardUser?: boolean } }).auth;
  if (!auth?.id || auth.isDashboardUser) return null;
  const id = Number(auth.id);
  return Number.isFinite(id) && id > 0 ? id : null;
};

const getForumToken = (req: Request): string | null => {
  const raw = req.header(FORUM_TOKEN_HEADER)?.trim();
  if (!raw) return null;
  return raw.replace(/^Bearer\s+/i, "") || null;
};

export const GamificationControllers = (actions: IGamificationActions) => {
  const handleError = (res: Response, error: unknown) => {
    const err = error instanceof Error ? error : new Error(String(error));
    if (err.name === UserNotExistException.name) return ErrorResponse(res, err, 404);
    if (err.name === UserNotActiveException.name) return ErrorResponse(res, err, 409);
    return ErrorResponse(res, err);
  };

  const requireAppUser = (req: Request, res: Response): number | null => {
    const userId = getAuthUserId(req);
    if (userId == null) {
      // Token del panel o sin cuenta de la app vinculada: no hay "yo".
      ErrorResponse(res, new UserNotExistException(), 404);
      return null;
    }
    return userId;
  };

  return {
    getMyBadges(req: Request, res: Response) {
      const userId = requireAppUser(req, res);
      if (userId == null) return;
      actions
        .getMyBadges(userId, getForumToken(req))
        .then((result) => SuccessResponse(res, 200, "Insignias obtenidas con éxito", result))
        .catch((error) => handleError(res, error));
    },

    getPublicBadges(req: Request, res: Response) {
      const userId = Number(req.params.id);
      if (!Number.isInteger(userId) || userId <= 0) {
        ErrorResponse(
          res,
          new CodedError(ERROR_CODES.GAM_INVALID_USER_ID, "id de usuario inválido", 400),
        );
        return;
      }
      actions
        .getPublicBadges(userId)
        .then((badges) => SuccessResponse(res, 200, "Insignias obtenidas con éxito", badges))
        .catch((error) => handleError(res, error));
    },

    recordActivity(req: Request, res: Response) {
      const userId = requireAppUser(req, res);
      if (userId == null) return;
      actions
        .recordActivity(userId, getForumToken(req))
        .then((result) => SuccessResponse(res, 200, "Actividad registrada", result))
        .catch((error) => handleError(res, error));
    },

    getMyLevel(req: Request, res: Response) {
      const userId = requireAppUser(req, res);
      if (userId == null) return;
      actions
        .getMyLevel(userId)
        .then((result) => SuccessResponse(res, 200, "Nivel obtenido con éxito", result))
        .catch((error) => handleError(res, error));
    },

    getLeaderboard(req: Request, res: Response) {
      const month = typeof req.query.month === "string" ? req.query.month : undefined;
      actions
        .getLeaderboard(month, getAuthUserId(req))
        .then((result) => SuccessResponse(res, 200, "Ranking obtenido con éxito", result))
        .catch((error) => handleError(res, error));
    },
  };
};
