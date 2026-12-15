import { QueryTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";
import { MAX_PUSH_DEVICES_PER_USER, type PushTokenStore } from "../../core/pushTokens.js";

/**
 * UserPushTokens con SQL parametrizado (Postgres 9.2: sin ON CONFLICT; el índice
 * único de token resuelve la carrera de dos altas simultáneas con un reintento).
 *
 * Ojo: la conexión usa omitNull, así que `Model.update({ fcmToken: null })` NO pone
 * NULL (solo toca updatedAt). Por eso los borrados de token van en SQL directo.
 */
const ID_CHUNK = 1000;

const validIds = (ids: number[]) =>
  [...new Set(ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647))];

const run = (sql: string, replacements: Record<string, unknown>) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT }) as Promise<any[]>;

const isUniqueViolation = (error: unknown) =>
  (error as { name?: string })?.name === "SequelizeUniqueConstraintError" ||
  (error as { parent?: { code?: string } })?.parent?.code === "23505";

export const PushTokenRepository = (): PushTokenStore => ({
  async register(userId, token) {
    // El dispositivo ahora es de esta cuenta: la anterior deja de recibir sus push ahí.
    await run(
      `UPDATE "Users" SET "fcmToken" = NULL WHERE "fcmToken" = :token AND id <> :userId RETURNING id`,
      { token, userId },
    );
    await run(
      `UPDATE "Users" SET "fcmToken" = :token, "updatedAt" = NOW() WHERE id = :userId RETURNING id`,
      { token, userId },
    );

    const upsert = async () => {
      const updated = await run(
        `UPDATE "UserPushTokens" SET "userId" = :userId, "lastSeenAt" = NOW()
          WHERE token = :token RETURNING id`,
        { token, userId },
      );
      if (updated.length > 0) return;
      await run(
        `INSERT INTO "UserPushTokens" ("userId", token, "createdAt", "lastSeenAt")
         SELECT :userId, :token, NOW(), NOW()
          WHERE NOT EXISTS (SELECT 1 FROM "UserPushTokens" WHERE token = :token)
         RETURNING id`,
        { token, userId },
      );
    };
    try {
      await upsert();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      await upsert();
    }

    await run(
      `DELETE FROM "UserPushTokens"
        WHERE "userId" = :userId
          AND id NOT IN (
            SELECT id FROM "UserPushTokens" WHERE "userId" = :userId
             ORDER BY "lastSeenAt" DESC, id DESC LIMIT ${MAX_PUSH_DEVICES_PER_USER}
          )
       RETURNING id`,
      { userId },
    );
  },

  async unregister(userId, token) {
    const removed = await run(
      `DELETE FROM "UserPushTokens" WHERE "userId" = :userId AND token = :token RETURNING id`,
      { userId, token },
    );
    const cleared = await run(
      `UPDATE "Users" SET "fcmToken" = NULL WHERE id = :userId AND "fcmToken" = :token RETURNING id`,
      { userId, token },
    );
    return removed.length > 0 || cleared.length > 0;
  },

  async tokensByUser(userIds) {
    const out = new Map<number, string[]>();
    const ids = validIds(userIds);
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const rows = await run(
        `SELECT "userId", token FROM "UserPushTokens" WHERE "userId" IN (:ids)
          ORDER BY "lastSeenAt" DESC`,
        { ids: ids.slice(i, i + ID_CHUNK) },
      );
      for (const row of rows) {
        const userId = Number(row.userId);
        const list = out.get(userId) ?? [];
        list.push(String(row.token));
        out.set(userId, list);
      }
    }
    return out;
  },

  async removeInvalid(tokens) {
    let removed = 0;
    for (const token of [...new Set(tokens)]) {
      const a = await run(`DELETE FROM "UserPushTokens" WHERE token = :token RETURNING id`, { token });
      const b = await run(
        `UPDATE "Users" SET "fcmToken" = NULL WHERE "fcmToken" = :token RETURNING id`,
        { token },
      );
      if (a.length > 0 || b.length > 0) removed += 1;
    }
    return removed;
  },
});
