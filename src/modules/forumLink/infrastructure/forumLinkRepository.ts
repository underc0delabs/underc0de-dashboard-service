import { QueryTypes, Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import type { ForumLink } from "../core/forumLinkPolicy.js";

/** Tabla "ForumAccountLinks" (migración 20261210120000). Postgres 9.2: sin ON CONFLICT. */
export interface IForumLinkRepository {
  findByMember(forumMemberId: number): Promise<ForumLink | null>;
  findByUsers(appUserIds: number[]): Promise<Map<number, ForumLink>>;
  /** Crea el vínculo. false si ya existía uno para esa cuenta o ese miembro (índices únicos). */
  create(link: ForumLink, linkedVia: string, transaction?: Transaction): Promise<boolean>;
  /** Vínculo de una cuenta con cómo y cuándo se hizo (panel). */
  findDetailsByUser(appUserId: number): Promise<ForumLinkDetails | null>;
  /**
   * Borra el vínculo SOLO si sigue siendo appUserId ↔ forumMemberId (lo que vio el
   * admin). true si borró una fila.
   */
  remove(appUserId: number, forumMemberId: number, transaction?: Transaction): Promise<boolean>;
}

export interface ForumLinkDetails extends ForumLink {
  linkedVia: string;
  createdAt: string | null;
}

const toLink = (r: any): ForumLink => ({
  appUserId: Number(r.appUserId),
  forumMemberId: Number(r.forumMemberId),
  forumRegisteredAt: Number(r.forumRegisteredAt ?? 0),
});

const isUniqueViolation = (error: any) =>
  error?.name === "SequelizeUniqueConstraintError" ||
  error?.parent?.code === "23505" ||
  error?.original?.code === "23505";

export const ForumLinkRepository = (): IForumLinkRepository => ({
  async findByMember(forumMemberId) {
    const rows = await sequelize.query<any>(
      `SELECT "appUserId", "forumMemberId", "forumRegisteredAt" FROM "ForumAccountLinks"
        WHERE "forumMemberId" = :id LIMIT 1`,
      { replacements: { id: forumMemberId }, type: QueryTypes.SELECT },
    );
    return rows.length ? toLink(rows[0]) : null;
  },

  async findByUsers(appUserIds) {
    const ids = [...new Set(appUserIds.filter((n) => Number.isSafeInteger(n) && n > 0))];
    const out = new Map<number, ForumLink>();
    if (!ids.length) return out;
    const rows = await sequelize.query<any>(
      `SELECT "appUserId", "forumMemberId", "forumRegisteredAt" FROM "ForumAccountLinks"
        WHERE "appUserId" IN (:ids)`,
      { replacements: { ids }, type: QueryTypes.SELECT },
    );
    for (const r of rows) out.set(Number(r.appUserId), toLink(r));
    return out;
  },

  async findDetailsByUser(appUserId) {
    const rows = await sequelize.query<any>(
      `SELECT "appUserId", "forumMemberId", "forumRegisteredAt", "linkedVia", "createdAt" FROM "ForumAccountLinks"
        WHERE "appUserId" = :id LIMIT 1`,
      { replacements: { id: appUserId }, type: QueryTypes.SELECT },
    );
    if (!rows.length) return null;
    const r = rows[0];
    const created = r.createdAt ? new Date(r.createdAt) : null;
    return {
      ...toLink(r),
      linkedVia: String(r.linkedVia ?? ""),
      createdAt: created && !Number.isNaN(created.getTime()) ? created.toISOString() : null,
    };
  },

  async remove(appUserId, forumMemberId, transaction) {
    // DELETE con RETURNING: Postgres 9.2 lo soporta y evita depender del rowCount del driver.
    const rows = await sequelize.query<any>(
      `DELETE FROM "ForumAccountLinks" WHERE "appUserId" = :appUserId AND "forumMemberId" = :forumMemberId
       RETURNING "id"`,
      { replacements: { appUserId, forumMemberId }, type: QueryTypes.SELECT, transaction },
    );
    return rows.length > 0;
  },

  async create(link, linkedVia, transaction) {
    try {
      await sequelize.query(
        `INSERT INTO "ForumAccountLinks" ("appUserId", "forumMemberId", "forumRegisteredAt", "linkedVia", "createdAt")
         VALUES (:appUserId, :forumMemberId, :forumRegisteredAt, :linkedVia, NOW())`,
        {
          replacements: { ...link, linkedVia: linkedVia.slice(0, 16) },
          type: QueryTypes.INSERT,
          transaction,
        },
      );
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  },
});

/**
 * Cuenta de la app vinculada a cada miembro del foro (SOLO por ForumAccountLinks).
 * Devuelve forumMemberId → appUserId. Solo lectura.
 */
export const findAppUsersByForumMembers = async (forumMemberIds: number[]): Promise<Map<number, number>> => {
  const ids = [...new Set(forumMemberIds.filter((n) => Number.isSafeInteger(n) && n > 0))];
  const out = new Map<number, number>();
  if (!ids.length) return out;
  const rows = await sequelize.query<any>(
    `SELECT "appUserId", "forumMemberId" FROM "ForumAccountLinks" WHERE "forumMemberId" IN (:ids)`,
    { replacements: { ids }, type: QueryTypes.SELECT },
  );
  for (const r of rows) out.set(Number(r.forumMemberId), Number(r.appUserId));
  return out;
};
