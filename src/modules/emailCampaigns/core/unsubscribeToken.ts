import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Token del enlace "darte de baja": identifica la fila de envío (EmailDeliveries.id) y va
 * firmado con HMAC-SHA256. No lleva el email, así no queda en los logs de acceso.
 * No vence: un enlace de baja tiene que seguir funcionando aunque el mail sea viejo.
 * deliveryId 0 = mail de prueba (la página explica que no da de baja a nadie).
 */

const sign = (secret: string, deliveryId: number): string =>
  createHmac("sha256", secret).update(`unsubscribe:v1:${deliveryId}`).digest("base64url").slice(0, 32);

export const createUnsubscribeToken = (secret: string, deliveryId: number): string => {
  if (!Number.isSafeInteger(deliveryId) || deliveryId < 0) throw new Error("deliveryId inválido");
  return `${deliveryId}.${sign(secret, deliveryId)}`;
};

export const verifyUnsubscribeToken = (secret: string, token: unknown): number | null => {
  if (typeof token !== "string" || token.length > 80) return null;
  const match = /^(\d{1,15})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!match) return null;
  const deliveryId = Number(match[1]);
  if (!Number.isSafeInteger(deliveryId)) return null;
  const expected = Buffer.from(sign(secret, deliveryId));
  const given = Buffer.from(match[2]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return deliveryId;
};
