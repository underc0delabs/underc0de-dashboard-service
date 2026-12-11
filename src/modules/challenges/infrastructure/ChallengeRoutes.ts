import { Request, Response, Router } from "express";
import { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../../../middlewares/JwtOrAppKeyAuth.js";
import { clientIp } from "../../../middlewares/clientIp.js";
import { createSimpleWindowRateLimiter } from "../../../middlewares/simpleApiRateLimiter.js";
import { challengeError, IChallengeActions } from "../core/actions/challengeActions.js";

/** Usuario de la app del token (nunca del panel ni de un parámetro: sin IDOR). */
const appUserId = (req: Request): number | null => {
  const auth = (req as { auth?: { id?: string | number; isDashboardUser?: boolean } }).auth;
  if (!auth?.id || auth.isDashboardUser) return null;
  const id = Number(auth.id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const userKey = (req: Request, scope: string) => `${scope}:u:${appUserId(req) ?? clientIp(req)}`;

export const ChallengeControllers = (actions: IChallengeActions) => {
  const run =
    (fn: (req: Request) => Promise<unknown>, msg: string) => (req: Request, res: Response) => {
      fn(req)
        .then((result) => SuccessResponse(res, 200, msg, result))
        .catch((error) => ErrorResponse(res, error instanceof Error ? error : new Error(String(error))));
    };

  const withUser = (fn: (userId: number, req: Request) => Promise<unknown>) => (req: Request) => {
    const userId = appUserId(req);
    if (userId == null) return Promise.reject(challengeError.userNotFound());
    return fn(userId, req);
  };

  return {
    getToday: run(withUser((userId) => actions.getToday(userId)), "Reto del día"),
    attempt: run(
      withUser((userId, req) => {
        const body = (req.body ?? {}) as { flag?: unknown; day?: unknown };
        return actions.attempt(userId, body.flag, body.day);
      }),
      "Intento registrado",
    ),
    history: run(withUser((userId) => actions.history(userId)), "Historial de retos"),
    getPublicToday: run(() => actions.getPublicToday(), "Reto del día"),
  };
};

const getChallengeRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const actions = dependencyManager.resolve("challengeActions") as IChallengeActions;
  const { getToday, attempt, history, getPublicToday } = ChallengeControllers(actions);
  const auth = jwtOrAppKeyAuth(jwtValidator);

  // Además del tope de 10 intentos por día (en la base), se frena la ráfaga por cuenta y
  // por IP: con muchas cuentas desde una IP no se puede probar en masa.
  const attemptByUser = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 5,
    key: (req) => userKey(req, "challenge-attempt"),
  });
  const attemptByIp = createSimpleWindowRateLimiter({
    windowMs: 10 * 60_000,
    max: 100,
    key: (req) => `challenge-attempt:ip:${clientIp(req)}`,
  });
  const readByUser = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 60,
    key: (req) => userKey(req, "challenge-read"),
  });
  const publicByIp = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 60,
    key: (req) => `challenge-public:ip:${clientIp(req)}`,
  });

  const router = Router();
  // Público (sin sesión): solo el enunciado de hoy. Sin pista, solución ni datos de usuarios.
  router.get("/challenges/today/public", publicByIp, getPublicToday);
  router.get("/challenges/today", auth, readByUser, getToday);
  router.post("/challenges/today/attempt", attemptByIp, auth, attemptByUser, attempt);
  router.get("/challenges/history", auth, readByUser, history);
  return router;
};

export default getChallengeRoutes;
