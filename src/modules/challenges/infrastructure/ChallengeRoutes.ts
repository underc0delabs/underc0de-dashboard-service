import { NextFunction, Request, Response, Router } from "express";
import { DependencyManager } from "../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../helpers/api.js";
import { IJwtValidator } from "../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../../../middlewares/JwtOrAppKeyAuth.js";
import { clientIp } from "../../../middlewares/clientIp.js";
import { createSimpleWindowRateLimiter } from "../../../middlewares/simpleApiRateLimiter.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { challengeError, IChallengeActions } from "../core/actions/challengeActions.js";

/** Orígenes web que pueden jugar sin cuenta (la página pública del reto). */
export const DEFAULT_PUBLIC_ORIGINS = ["https://underc0de.org"];

export const publicOrigins = (env: NodeJS.ProcessEnv = process.env): string[] => {
  const raw = env.CHALLENGE_PUBLIC_ORIGINS?.trim();
  if (!raw) return DEFAULT_PUBLIC_ORIGINS;
  return raw
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter((o) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o) || /^http:\/\/localhost(:\d+)?$/i.test(o));
};

/**
 * CORS solo para la página pública del reto (el CORS global de la API es "*"): pisa el
 * header con el origen exacto y rechaza los navegadores de otros orígenes. Sin Origin
 * (curl, apps) pasa: el freno real es el límite por IP.
 */
export const publicOriginGuard = (allowed: string[]) => (req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  res.removeHeader("Access-Control-Allow-Origin");
  res.setHeader("Vary", "Origin");
  if (origin === undefined) return next();
  if (typeof origin !== "string" || !allowed.includes(origin)) {
    return ErrorResponse(
      res,
      new CodedError(ERROR_CODES.CHL_PUBLIC_ORIGIN, "Origen no permitido.", 403),
    );
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  next();
};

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
    unlockHint: run(
      withUser((userId, req) => {
        const body = (req.body ?? {}) as { index?: unknown; day?: unknown };
        return actions.unlockHint(userId, body.index, body.day);
      }),
      "Pista desbloqueada",
    ),
    getPublicToday: run(() => actions.getPublicToday(), "Reto del día"),
    publicAttempt: run((req) => {
      const body = (req.body ?? {}) as { flag?: unknown; day?: unknown };
      return actions.publicAttempt(body.flag, body.day);
    }, "Intento registrado"),
  };
};

const getChallengeRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const actions = dependencyManager.resolve("challengeActions") as IChallengeActions;
  const { getToday, attempt, history, unlockHint, getPublicToday, publicAttempt } = ChallengeControllers(actions);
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

  const hintByUser = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 10,
    key: (req) => userKey(req, "challenge-hint"),
  });
  // Web sin cuenta: límite fuerte por IP (por minuto y por día) y un techo global para que
  // muchas IPs juntas no sirvan para probar flags en masa.
  const publicAttemptByIpMinute = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 4,
    key: (req) => `challenge-public-attempt:m:${clientIp(req)}`,
  });
  const publicAttemptByIpDay = createSimpleWindowRateLimiter({
    windowMs: 24 * 60 * 60_000,
    max: 15,
    key: (req) => `challenge-public-attempt:d:${clientIp(req)}`,
  });
  const publicAttemptGlobal = createSimpleWindowRateLimiter({
    windowMs: 10 * 60_000,
    max: 1500,
    key: () => "challenge-public-attempt:global",
  });
  const originGuard = publicOriginGuard(publicOrigins());

  const router = Router();
  // Público (sin sesión): solo el enunciado de hoy. Sin pista, solución ni datos de usuarios.
  router.get("/challenges/today/public", publicByIp, getPublicToday);
  router.get("/challenges/today", auth, readByUser, getToday);
  router.post("/challenges/today/attempt", attemptByIp, auth, attemptByUser, attempt);
  router.get("/challenges/history", auth, readByUser, history);
  router.post("/challenges/today/hint", auth, hintByUser, unlockHint);
  // Página pública del reto (underc0de.org/reto): valida el flag sin cuenta, sin XP ni racha.
  // El navegador lo manda como formulario (sin preflight) desde el origen permitido.
  router.post(
    "/challenges/today/public-attempt",
    originGuard,
    publicAttemptGlobal,
    publicAttemptByIpMinute,
    publicAttemptByIpDay,
    publicAttempt,
  );
  return router;
};

export default getChallengeRoutes;
