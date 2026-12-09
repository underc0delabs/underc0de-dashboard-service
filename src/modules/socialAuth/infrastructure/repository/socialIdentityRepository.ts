import { QueryTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";
import type { SocialProvider } from "../../core/domain/socialAuth.js";
import type { ISocialIdentityRepository, SocialIdentityLink } from "../../core/domain/socialIdentity.js";

/**
 * Vínculos Google/Apple ↔ miembro del foro (tabla "SocialIdentities").
 * SQL con parámetros, compatible con Postgres 9.2 (sin ON CONFLICT): el alta
 * concurrente se resuelve con el índice único y relectura.
 */
export const SocialIdentityRepository = (): ISocialIdentityRepository => ({
  async findBySubject(provider: SocialProvider, subject: string) {
    const rows = await sequelize.query<{
      forumMemberId: number;
      forumRegisteredAt: number | string;
      email: string | null;
    }>(
      `SELECT "forumMemberId", "forumRegisteredAt", email FROM "SocialIdentities"
        WHERE provider = :provider AND subject = :subject
        LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { provider, subject } },
    );
    if (!rows.length) return null;
    return {
      provider,
      subject,
      forumMemberId: Number(rows[0].forumMemberId),
      forumRegisteredAt: Number(rows[0].forumRegisteredAt),
      email: rows[0].email ?? null,
    };
  },

  async link(input: SocialIdentityLink) {
    try {
      await sequelize.query(
        `INSERT INTO "SocialIdentities" (provider, subject, "forumMemberId", "forumRegisteredAt", email, "linkedVia", "createdAt", "lastLoginAt")
         VALUES (:provider, :subject, :forumMemberId, :forumRegisteredAt, :email, :linkedVia, NOW(), NOW())`,
        {
          type: QueryTypes.INSERT,
          replacements: {
            provider: input.provider,
            subject: input.subject,
            forumMemberId: input.forumMemberId,
            forumRegisteredAt: input.forumRegisteredAt,
            email: input.email,
            linkedVia: input.linkedVia,
          },
        },
      );
    } catch (error: any) {
      // Otro pedido lo vinculó en paralelo: vale el primero.
      if (error?.name !== "SequelizeUniqueConstraintError") throw error;
    }
  },

  async touch(provider: SocialProvider, subject: string) {
    await sequelize.query(
      `UPDATE "SocialIdentities" SET "lastLoginAt" = NOW()
        WHERE provider = :provider AND subject = :subject`,
      { type: QueryTypes.UPDATE, replacements: { provider, subject } },
    );
  },
});
