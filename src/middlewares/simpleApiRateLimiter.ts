import { NextFunction, Request, Response } from "express";

/** Más allá de esto se barren las ventanas vencidas; si sigue lleno se descarta la más vieja. */
const DEFAULT_MAX_KEYS = 50_000;

export const createSimpleWindowRateLimiter = (opts: {
  windowMs: number;
  max: number;
  key: (req: Request) => string;
  maxKeys?: number;
  now?: () => number;
  /** Código de error propio para el 429 (si no, el middleware arma uno por la ruta). */
  code?: string;
}) => {
  const maxKeys = opts.maxKeys ?? DEFAULT_MAX_KEYS;
  const clock = opts.now ?? Date.now;
  // Map conserva el orden de inserción: las primeras claves son las ventanas más viejas.
  const buckets = new Map<string, { count: number; windowStartMs: number }>();

  const makeRoom = (now: number) => {
    for (const [k, b] of buckets) {
      if (now - b.windowStartMs >= opts.windowMs) buckets.delete(k);
    }
    // Con muchas claves vivas (muchas IPs a la vez) se descartan las más viejas: la
    // memoria queda acotada aunque alguien rote direcciones.
    while (buckets.size >= maxKeys) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  };

  return (req: Request, res: Response, next: NextFunction) => {
    const key = opts.key(req);
    const now = clock();

    let b = buckets.get(key);
    if (!b || now - b.windowStartMs >= opts.windowMs) {
      buckets.delete(key);
      if (buckets.size >= maxKeys) makeRoom(now);
      b = { count: 0, windowStartMs: now };
      buckets.set(key, b);
    }

    b.count += 1;

    if (b.count > opts.max) {
      return res.status(429).json({
        status: 429,
        success: false,
        msg: "Demasiadas solicitudes, probá más tarde",
        ...(opts.code ? { code: opts.code } : {}),
        result: null,
        pagination: null,
      });
    }

    next();
  };
};
