import { QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import type { ForumLink } from "../core/forumLinkPolicy.js";

/** Tabla "ForumAccountLinks" (migración 20261210120000). Postgres 9.2: sin ON CONFLICT. */
export interface IForumLinkRepository {
  findByMember(forumMemberId: number): Promise<ForumLink | null>;
  findByUsers(appUserIds: number[]): Promise<Map<number, ForumLink>>;
  /** Crea el vínculo. false si ya existía uno para esa cuenta o ese miembro (índices únicos). */
  create(link: ForumLink, linkedVia: string): Promise<boolean>;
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

  async create(link, linkedVia) {
    try {
      await sequelize.query(
        `INSERT INTO "ForumAccountLinks" ("appUserId", "forumMemberId", "forumRegisteredAt", "linkedVia", "createdAt")
         VALUES (:appUserId, :forumMemberId, :forumRegisteredAt, :linkedVia, NOW())`,
        {
          replacements: { ...link, linkedVia: linkedVia.slice(0, 16) },
          type: QueryTypes.INSERT,
        },
      );
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  },
});
