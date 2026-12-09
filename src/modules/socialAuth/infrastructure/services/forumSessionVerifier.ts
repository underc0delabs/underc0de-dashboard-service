import jwt from "jsonwebtoken";

/** Ventana para vincular: la sesión del foro tiene que ser de un login recién hecho. */
export const LINK_SESSION_MAX_AGE_SECONDS = 15 * 60;

/**
 * Verifica la sesión del foro que manda la app para vincular Google/Apple a una
 * cuenta (después de entrar con usuario y contraseña). Exige el formato de
 * api-foro (HS256, iss smfApi, aud smfApiClient, data.id_member) y que se haya
 * emitido hace poco: un token viejo o robado no alcanza para atar una cuenta
 * de Google/Apple ajena para siempre. Devuelve el id del miembro o null.
 */
export const createForumSessionVerifier =
  (
    forumSecret: string,
    maxAgeSeconds = LINK_SESSION_MAX_AGE_SECONDS,
    now: () => number = () => Date.now(),
  ) =>
  (token: string): { idMember: number } | null => {
    if (!forumSecret?.trim() || typeof token !== "string" || !token.trim()) return null;
    try {
      const clock = Math.floor(now() / 1000);
      const decoded = jwt.verify(token.trim(), forumSecret, {
        algorithms: ["HS256"],
        issuer: "smfApi",
        audience: "smfApiClient",
        clockTimestamp: clock,
      }) as { iat?: number; data?: { id_member?: string | number } };
      const iat = Number(decoded?.iat);
      if (!Number.isFinite(iat) || iat > clock + 60 || clock - iat > maxAgeSeconds) return null;
      const idMember = Number(decoded?.data?.id_member);
      if (!Number.isInteger(idMember) || idMember <= 0) return null;
      return { idMember };
    } catch {
      return null;
    }
  };
