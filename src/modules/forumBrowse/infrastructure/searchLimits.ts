import { NextFunction, Request, Response } from "express";

/**
 * Límites de la búsqueda del foro (GET /forum/search).
 *
 * Medido en la base del foro (MySQL 8, 2026-12-15): una búsqueda por asunto tarda
 * ~0,05 s, pero una por texto con palabras comunes ("como para") llega a ~3,3 s
 * de CPU (el techo por consulta es 4 s). Con el límite anterior (40 por minuto
 * por IP) una sola IP podía tener ocupados ~2 núcleos del servidor del foro.
 * Por eso: menos por usuario/IP y un tope de búsquedas simultáneas en todo el
 * proceso, para que ni muchas IPs juntas saturen la base.
 *
 * Configurables por env (enteros; fuera de rango se usa el valor por defecto):
 * - FORUM_SEARCH_PER_USER_PER_MIN (6): por usuario, o por IP sin sesión.
 * - FORUM_SEARCH_PER_IP_PER_MIN (20): techo por IP (más alto por CGNAT).
 * - FORUM_SEARCH_MAX_CONCURRENT (3): búsquedas a la vez; el resto recibe 429.
 */
export type ForumSearchLimits = { perUser: number; perIp: number; maxConcurrent: number };

export const DEFAULT_FORUM_SEARCH_LIMITS: ForumSearchLimits = {
  perUser: 6,
  perIp: 20,
  maxConcurrent: 3,
};

const intInRange = (raw: unknown, min: number, max: number, fallback: number): number => {
  if (typeof raw !== "string" || !/^\s*\d+\s*$/.test(raw)) return fallback;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
};

export const forumSearchLimitsFromEnv = (
  env: Record<string, string | undefined> = process.env,
): ForumSearchLimits => {
  const perUser = intInRange(env.FORUM_SEARCH_PER_USER_PER_MIN, 1, 120, DEFAULT_FORUM_SEARCH_LIMITS.perUser);
  const perIp = intInRange(env.FORUM_SEARCH_PER_IP_PER_MIN, 1, 600, DEFAULT_FORUM_SEARCH_LIMITS.perIp);
  return {
    perUser,
    // El techo por IP nunca queda por debajo del de un usuario.
    perIp: Math.max(perIp, perUser),
    maxConcurrent: intInRange(env.FORUM_SEARCH_MAX_CONCURRENT, 1, 50, DEFAULT_FORUM_SEARCH_LIMITS.maxConcurrent),
  };
};

/**
 * Deja pasar como mucho `max` pedidos a la vez; el resto, 429 al instante (no se
 * encolan: una cola larga también ocupa conexiones y memoria). El lugar se
 * libera cuando la respuesta termina o la conexión se corta.
 */
export const createConcurrencyGate = (max: number, code?: string) => {
  let active = 0;
  const middleware = (_req: Request, res: Response, next: NextFunction) => {
    if (active >= max) {
      return res.status(429).json({
        status: 429,
        success: false,
        msg: "Hay muchas búsquedas en curso, probá en unos segundos",
        ...(code ? { code } : {}),
        result: null,
        pagination: null,
      });
    }
    active += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      active -= 1;
    };
    res.once("finish", release);
    res.once("close", release);
    next();
  };
  return Object.assign(middleware, { active: () => active });
};
