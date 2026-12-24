import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Huella de la contraseña guardada que viaja en el token del panel (claim `pwv`).
 * Si la contraseña cambia, los tokens emitidos con la anterior dejan de valer en el siguiente
 * request (igual que la "huella" de sesión del sistema de gestión en PHP).
 *
 * Es un HMAC con el secreto del JWT: el token no revela nada del hash.
 */
export const passwordFingerprint = (passwordHash: string, secret: string): string =>
  createHmac("sha256", secret).update(`admin-pw:${passwordHash}`).digest("hex").slice(0, 24);

export const fingerprintMatches = (expected: string, received: unknown): boolean => {
  if (typeof received !== "string" || received.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(received));
};
