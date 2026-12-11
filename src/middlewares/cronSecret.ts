import { createHash, timingSafeEqual } from "crypto";
import { NextFunction, Request, Response } from "express";

/**
 * Compara el header X-Cron-Secret con CRON_SECRET en tiempo constante (se comparan los SHA-256,
 * así tampoco se filtra el largo). Sin CRON_SECRET configurado nunca coincide.
 */
export const cronSecretMatches = (
  headerValue: string | undefined | null,
  expected: string | undefined | null = process.env.CRON_SECRET
): boolean => {
  const secret = String(expected ?? "").trim();
  const given = String(headerValue ?? "").trim();
  if (!secret || !given) return false;
  const a = createHash("sha256").update(given, "utf8").digest();
  const b = createHash("sha256").update(secret, "utf8").digest();
  return timingSafeEqual(a, b);
};

/** Solo el cron del servidor (X-Cron-Secret); sin alternativa por JWT. */
export const requireCronSecret = (req: Request, res: Response, next: NextFunction) => {
  if (cronSecretMatches(req.header("x-cron-secret"))) return next();
  return res.status(401).json({ status: 401, success: false, msg: "No autorizado", result: null });
};
