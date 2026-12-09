import { NextFunction, Request, Response } from "express";
import { QueryTypes } from "sequelize";
import { sequelize } from "../server/DbConnection.js";

/**
 * Va después del jwtValidator, en rutas "me" que la app llama sin X-User-Id.
 *
 * Con el JWT del foro, el validador busca la cuenta de la app por email. Si el
 * email del foro no coincide con el de la cuenta (cuentas vinculadas), deja
 * `req.auth` sin id y el endpoint no sabe quién llama. Con X-User-Id el
 * validador acepta la cuenta si el username coincide con el del foro; acá se
 * aplica esa misma regla sin el header: una sola cuenta activa con ese
 * username exacto (sin distinguir mayúsculas). Si hay cero o más de una, no se
 * resuelve nada y el endpoint responde como siempre.
 *
 * El member_name sale del JWT del foro ya verificado por el validador; nunca
 * de un header o del body.
 */
export const resolveForumLinkedUser = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  const auth = (req as any).auth as
    | { id?: unknown; isDashboardUser?: boolean; isNewUser?: boolean; forumMemberName?: string }
    | undefined;
  try {
    if (
      auth &&
      !auth.isDashboardUser &&
      (auth.id == null || String(auth.id).trim() === "") &&
      typeof auth.forumMemberName === "string" &&
      auth.forumMemberName.trim()
    ) {
      const rows = await sequelize.query<{ id: number; status: boolean | null }>(
        `SELECT id, status FROM "Users" WHERE lower(username) = lower(:name) LIMIT 2`,
        { replacements: { name: auth.forumMemberName.trim() }, type: QueryTypes.SELECT }
      );
      if (rows.length === 1 && rows[0].status !== false) {
        (req as any).auth = {
          id: String(rows[0].id),
          isAdmin: false,
          isDashboardUser: false,
          forumEmail: (auth as any).forumEmail,
          forumMemberName: auth.forumMemberName,
        };
      }
    }
  } catch (error) {
    console.warn("[Auth] No se pudo resolver la cuenta vinculada:", (error as Error)?.message);
  }
  next();
};
