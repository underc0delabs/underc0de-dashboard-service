import jwt from "jsonwebtoken";
import type { ForumMemberRow } from "../../../../helpers/forumSmfDb.js";

/**
 * Token del foro con el mismo formato que api-foro (doLogin): HS256 con el
 * secreto del foro (FORUM_JWT_SECRET, el mismo que ya usa el validador para
 * aceptar estos tokens), iss smfApi, aud smfApiClient y `data` con el miembro.
 * Con este token la app usa el foro (userData, posts, actividad) y este backend
 * igual que después de entrar con usuario y contraseña.
 */
export const createForumTokenIssuer =
  (secret: string, ttlDays: number, now: () => number = () => Date.now()) =>
  async (member: ForumMemberRow): Promise<string> => {
    if (!secret?.trim()) {
      throw new Error("FORUM_JWT_SECRET no configurado");
    }
    const iat = Math.floor(now() / 1000);
    const payload = {
      iss: "smfApi",
      aud: "smfApiClient",
      iat,
      nbf: iat,
      exp: iat + Math.max(1, ttlDays) * 24 * 60 * 60,
      data: {
        // PDO devuelve id_member como string: se respeta el mismo tipo.
        id_member: String(member.idMember),
        member_name: member.memberName,
        real_name: member.realName,
        email: member.email,
      },
    };
    return jwt.sign(payload, secret, { algorithm: "HS256" });
  };
