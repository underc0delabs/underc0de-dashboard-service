/**
 * Tokens push por dispositivo (tabla UserPushTokens). Users.fcmToken queda como
 * "último token" por compatibilidad; las push salen a todos los dispositivos.
 */

/** Dispositivos por cuenta: al registrar uno nuevo se borran los menos usados. */
export const MAX_PUSH_DEVICES_PER_USER = 5;

/**
 * Forma de un token de FCM (base64url con ":"). Rechaza basura y, sobre todo, JWT
 * (llevan puntos): la app guardaba por error el JWT del foro como token push.
 */
export const isValidPushToken = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 4096 &&
  /^[A-Za-z0-9:_-]+$/.test(value);

export interface PushTokenStore {
  /** Asocia el token a la cuenta (si era de otra, pasa a esta) y lo marca como visto. */
  register(userId: number, token: string): Promise<void>;
  /** Borra el token solo si es de esa cuenta (logout). Devuelve si borró algo. */
  unregister(userId: number, token: string): Promise<boolean>;
  /** Tokens de cada usuario (todos sus dispositivos). */
  tokensByUser(userIds: number[]): Promise<Map<number, string[]>>;
  /** Borra tokens que FCM dio por muertos (de UserPushTokens y de Users.fcmToken). */
  removeInvalid(tokens: string[]): Promise<number>;
}
