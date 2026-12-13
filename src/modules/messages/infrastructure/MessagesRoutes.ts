import { Request, Response, Router } from "express";
import { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { clientIp } from "../../../middlewares/clientIp.js";
import { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../../../middlewares/JwtOrAppKeyAuth.js";
import { createSimpleWindowRateLimiter } from "../../../middlewares/simpleApiRateLimiter.js";
import { appUserIdOf } from "../../forumBrowse/core/myTopics.js";
import type { INotificationDispatcher } from "../../notifications/core/NotificationDispatcher.js";
import { IMessagesService, MessagesService } from "../core/messagesService.js";
import { ForumPmApi } from "./forumPmApi.js";
import { SmfPmGateway } from "./smfPmGateway.js";
import { SocialLookups } from "./socialLookups.js";

/**
 * Mensajes privados del foro (contrato: documentacion/contrato-perfil-amigo-mensajes.md §2).
 * Auth JWT obligatoria; la identidad es req.auth (tokens del panel y altas a medio
 * hacer no cuentan: appUserIdOf).
 *
 * Límites: lecturas 60/min por usuario y 120/min por IP; envío 20/min y 200/día por
 * usuario y 30/min por IP.
 */
const userKey = (req: Request) => {
  const id = appUserIdOf((req as any).auth);
  return id === null ? `ip:${clientIp(req)}` : `u:${id}`;
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const buildMessagesRouter = (
  auth: ReturnType<typeof jwtOrAppKeyAuth>,
  service: IMessagesService,
) => {
  const readIp = createSimpleWindowRateLimiter({ windowMs: MINUTE, max: 120, key: (r) => `${clientIp(r)}|pm-read-ip` });
  const readUser = createSimpleWindowRateLimiter({ windowMs: MINUTE, max: 60, key: (r) => `${userKey(r)}|pm-read` });
  const sendIp = createSimpleWindowRateLimiter({ windowMs: MINUTE, max: 30, key: (r) => `${clientIp(r)}|pm-send-ip` });
  const sendUserMinute = createSimpleWindowRateLimiter({ windowMs: MINUTE, max: 20, key: (r) => `${userKey(r)}|pm-send-min` });
  const sendUserDay = createSimpleWindowRateLimiter({ windowMs: DAY, max: 200, key: (r) => `${userKey(r)}|pm-send-day` });

  const handle =
    (work: (appUserId: number, req: Request) => Promise<unknown>, message: string, status = 200) =>
    (req: Request, res: Response) => {
      const appUserId = appUserIdOf((req as any).auth);
      if (appUserId === null) {
        ErrorResponse(res, new CodedError(ERROR_CODES.AUTH_INVALID_TOKEN, "No autorizado", 401));
        return;
      }
      work(appUserId, req)
        .then((result) => SuccessResponse(res, status, message, result))
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  const q = (req: Request) => (req.query ?? {}) as Record<string, unknown>;

  const router = Router();
  router.get(
    "/messages/conversations",
    readIp,
    auth,
    readUser,
    handle((id, req) => service.conversations(id, q(req)), "Conversaciones obtenidas"),
  );
  router.get(
    "/messages/unread-count",
    readIp,
    auth,
    readUser,
    handle((id) => service.unreadCount(id), "Mensajes sin leer"),
  );
  router.get(
    "/messages/with/:forumMemberId",
    readIp,
    auth,
    readUser,
    handle((id, req) => service.thread(id, req.params.forumMemberId, q(req)), "Conversación obtenida"),
  );
  router.post(
    "/messages/with/:forumMemberId",
    sendIp,
    auth,
    sendUserMinute,
    sendUserDay,
    handle((id, req) => service.send(id, req.params.forumMemberId, req.body?.body), "Mensaje enviado"),
  );
  return router;
};

const getMessagesRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const dispatcher = dependencyManager.resolve("notificationDispatcher") as INotificationDispatcher;
  const service = MessagesService({
    pm: SmfPmGateway(),
    api: ForumPmApi(),
    social: SocialLookups(),
    notify: (request) => dispatcher.dispatch(request),
  });
  return buildMessagesRouter(jwtOrAppKeyAuth(jwtValidator), service);
};

export default getMessagesRoutes;
