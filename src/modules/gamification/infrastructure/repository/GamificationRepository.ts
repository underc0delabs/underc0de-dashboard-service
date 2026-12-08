import { randomUUID } from "node:crypto";
import { QueryTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";

/**
 * Acceso a datos de gamificación. SQL crudo y compatible con Postgres 9.2
 * (prod): nada de ON CONFLICT, FILTER, LATERAL ni jsonb. La idempotencia se
 * logra con INSERT ... WHERE NOT EXISTS + el índice único, y si dos pedidos
 * concurrentes chocan, la violación de unicidad se toma como "ya existía".
 */

const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}) =>
  sequelize.query(sql, { type: QueryTypes.SELECT, replacements }) as Promise<T[]>;

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const isUniqueViolation = (error: unknown): boolean => {
  const err = error as { name?: string; original?: { code?: string }; parent?: { code?: string } };
  return (
    err?.name === "SequelizeUniqueConstraintError" ||
    err?.original?.code === "23505" ||
    err?.parent?.code === "23505"
  );
};

export interface GamificationUserRow {
  id: number;
  username: string;
  email: string;
  name: string | null;
  lastname: string | null;
  phone: string | null;
  birthday: Date | string | null;
  country: string | null;
  province: string | null;
  avatar: string | null;
  is_pro: boolean | null;
  status: boolean;
  createdAt: Date | string;
}

export interface UserBadgeRow {
  badgeId: string;
  awardedAt: Date;
}

export interface BadgeCounts {
  raffleEntries: number;
  rafflesWon: number;
  eventsAttended: number;
  connections: number;
  activePlans: number;
}

export type UserCountMap = Map<number, number>;

export interface MonthlyRawData {
  raffleEntries: UserCountMap;
  connections: UserCountMap;
  eventCheckins: UserCountMap;
  badges: UserCountMap;
  activeDays: Map<number, string[]>;
}

export interface PublicLeaderboardUser {
  id: number;
  username: string;
  avatar: string | null;
}

export interface IGamificationRepository {
  findUser(userId: number): Promise<GamificationUserRow | null>;
  listActiveUserIds(afterId: number, limit: number): Promise<number[]>;
  getBadgeCounts(userId: number, email: string): Promise<BadgeCounts>;
  listUserBadges(userId: number): Promise<UserBadgeRow[]>;
  /** Inserta si no existe. Devuelve true solo si la insertó este llamado. */
  awardBadge(userId: number, badgeId: string, awardedAt: Date): Promise<boolean>;
  /** Registra el día (idempotente). Devuelve true si es el primer registro del día. */
  recordActivityDay(userId: number, day: string, forumLevel: number | null): Promise<boolean>;
  listActivityDays(userId: number): Promise<string[]>;
  getMonthlyRawData(range: {
    start: Date;
    end: Date;
    firstDay: string;
    nextMonthFirstDay: string;
  }): Promise<MonthlyRawData>;
  findActiveUsersByIds(ids: number[]): Promise<PublicLeaderboardUser[]>;
  latestForumLevels(ids: number[]): Promise<Map<number, number>>;
}

const toCountMap = (rows: Array<{ userId: unknown; n: unknown }>): UserCountMap => {
  const map: UserCountMap = new Map();
  for (const row of rows) {
    const userId = num(row.userId);
    if (userId > 0) map.set(userId, num(row.n));
  }
  return map;
};

const toDayString = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? "").slice(0, 10);
};

export const GamificationRepository = (): IGamificationRepository => ({
  async findUser(userId) {
    const rows = await select<GamificationUserRow>(
      `SELECT id, username, email, name, lastname, phone, birthday, country, province,
              avatar, is_pro, status, "createdAt"
         FROM "Users" WHERE id = :userId LIMIT 1`,
      { userId },
    );
    return rows[0] ?? null;
  },

  async listActiveUserIds(afterId, limit) {
    const rows = await select<{ id: number }>(
      `SELECT id FROM "Users" WHERE status = true AND id > :afterId ORDER BY id ASC LIMIT :limit`,
      { afterId, limit },
    );
    return rows.map((row) => num(row.id));
  },

  async getBadgeCounts(userId, email) {
    const rows = await select<Record<string, unknown>>(
      `SELECT
         (SELECT COUNT(*) FROM "RaffleParticipants" WHERE "userId" = :userId) AS "raffleEntries",
         (SELECT COUNT(*) FROM "RaffleDraws"
            WHERE "winnerUserId" = :userId AND superseded = false) AS "rafflesWon",
         (SELECT COUNT(DISTINCT be."bingoEventId")
            FROM "BingoCheckins" bc
            JOIN "BingoBoardEntries" be ON be.id = bc."boardEntryId"
            JOIN "BingoParticipants" bp ON bp.id = be."participantId"
            WHERE LOWER(bp.email) = LOWER(:email)) AS "eventsAttended",
         (SELECT COUNT(*) FROM "UserConnections"
            WHERE status = 'accepted'
              AND ("requesterId" = :userId OR "addresseeId" = :userId)) AS "connections",
         (SELECT COUNT(*) FROM "SubscriptionPlans"
            WHERE "userId" = :userId AND status = 'ACTIVE') AS "activePlans"`,
      { userId, email: email ?? "" },
    );
    const row = rows[0] ?? {};
    return {
      raffleEntries: num(row.raffleEntries),
      rafflesWon: num(row.rafflesWon),
      eventsAttended: num(row.eventsAttended),
      connections: num(row.connections),
      activePlans: num(row.activePlans),
    };
  },

  async listUserBadges(userId) {
    const rows = await select<{ badgeId: string; awardedAt: Date | string }>(
      `SELECT "badgeId", "awardedAt" FROM "UserBadges"
        WHERE "userId" = :userId ORDER BY "awardedAt" ASC`,
      { userId },
    );
    return rows.map((row) => ({
      badgeId: String(row.badgeId),
      awardedAt: new Date(row.awardedAt),
    }));
  },

  async awardBadge(userId, badgeId, awardedAt) {
    try {
      const [rows] = (await sequelize.query(
        `INSERT INTO "UserBadges" (id, "userId", "badgeId", "awardedAt", "createdAt", "updatedAt")
         SELECT CAST(:id AS uuid), CAST(:userId AS integer), CAST(:badgeId AS varchar),
                CAST(:awardedAt AS timestamptz), CAST(:awardedAt AS timestamptz),
                CAST(:awardedAt AS timestamptz)
          WHERE NOT EXISTS (
            SELECT 1 FROM "UserBadges" WHERE "userId" = :userId AND "badgeId" = :badgeId
          )
         RETURNING "badgeId"`,
        { replacements: { id: randomUUID(), userId, badgeId, awardedAt } },
      )) as [unknown[], unknown];
      return Array.isArray(rows) && rows.length > 0;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  },

  async recordActivityDay(userId, day, forumLevel) {
    const now = new Date();
    let inserted = false;
    try {
      const [rows] = (await sequelize.query(
        `INSERT INTO "UserActivityDays" (id, "userId", day, "forumLevel", "createdAt", "updatedAt")
         SELECT CAST(:id AS uuid), CAST(:userId AS integer), CAST(:day AS date),
                CAST(:forumLevel AS smallint), CAST(:now AS timestamptz),
                CAST(:now AS timestamptz)
          WHERE NOT EXISTS (
            SELECT 1 FROM "UserActivityDays" WHERE "userId" = :userId AND day = CAST(:day AS date)
          )
         RETURNING id`,
        { replacements: { id: randomUUID(), userId, day, forumLevel, now } },
      )) as [unknown[], unknown];
      inserted = Array.isArray(rows) && rows.length > 0;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    if (!inserted && forumLevel != null) {
      await sequelize.query(
        `UPDATE "UserActivityDays" SET "forumLevel" = :forumLevel, "updatedAt" = :now
          WHERE "userId" = :userId AND day = :day`,
        { replacements: { userId, day, forumLevel, now } },
      );
    }
    return inserted;
  },

  async listActivityDays(userId) {
    const rows = await select<{ day: unknown }>(
      `SELECT day FROM "UserActivityDays" WHERE "userId" = :userId ORDER BY day ASC`,
      { userId },
    );
    return rows.map((row) => toDayString(row.day));
  },

  async getMonthlyRawData({ start, end, firstDay, nextMonthFirstDay }) {
    const replacements = { start, end, firstDay, nextMonthFirstDay };
    const [raffles, connections, events, badges, days] = await Promise.all([
      select<{ userId: unknown; n: unknown }>(
        `SELECT "userId", COUNT(*) AS n FROM "RaffleParticipants"
          WHERE "enteredAt" >= :start AND "enteredAt" < :end
          GROUP BY "userId"`,
        replacements,
      ),
      select<{ userId: unknown; n: unknown }>(
        `SELECT t.uid AS "userId", COUNT(*) AS n FROM (
           SELECT "requesterId" AS uid FROM "UserConnections"
            WHERE status = 'accepted'
              AND COALESCE("respondedAt", "updatedAt") >= :start
              AND COALESCE("respondedAt", "updatedAt") < :end
           UNION ALL
           SELECT "addresseeId" AS uid FROM "UserConnections"
            WHERE status = 'accepted'
              AND COALESCE("respondedAt", "updatedAt") >= :start
              AND COALESCE("respondedAt", "updatedAt") < :end
         ) t GROUP BY t.uid`,
        replacements,
      ),
      select<{ userId: unknown; n: unknown }>(
        `SELECT u.id AS "userId", COUNT(DISTINCT be."bingoEventId") AS n
           FROM "BingoCheckins" bc
           JOIN "BingoBoardEntries" be ON be.id = bc."boardEntryId"
           JOIN "BingoParticipants" bp ON bp.id = be."participantId"
           JOIN "Users" u ON LOWER(u.email) = LOWER(bp.email)
          WHERE bc."checkedInAt" >= :start AND bc."checkedInAt" < :end
          GROUP BY u.id`,
        replacements,
      ),
      select<{ userId: unknown; n: unknown }>(
        `SELECT "userId", COUNT(*) AS n FROM "UserBadges"
          WHERE "awardedAt" >= :start AND "awardedAt" < :end
          GROUP BY "userId"`,
        replacements,
      ),
      select<{ userId: unknown; day: unknown }>(
        `SELECT "userId", day FROM "UserActivityDays"
          WHERE day >= :firstDay AND day < :nextMonthFirstDay`,
        replacements,
      ),
    ]);

    const activeDays = new Map<number, string[]>();
    for (const row of days) {
      const userId = num(row.userId);
      if (userId <= 0) continue;
      const list = activeDays.get(userId) ?? [];
      list.push(toDayString(row.day));
      activeDays.set(userId, list);
    }

    return {
      raffleEntries: toCountMap(raffles),
      connections: toCountMap(connections),
      eventCheckins: toCountMap(events),
      badges: toCountMap(badges),
      activeDays,
    };
  },

  async findActiveUsersByIds(ids) {
    if (ids.length === 0) return [];
    const rows = await select<PublicLeaderboardUser>(
      `SELECT id, username, avatar FROM "Users" WHERE status = true AND id IN (:ids)`,
      { ids },
    );
    return rows.map((row) => ({
      id: num(row.id),
      username: String(row.username ?? ""),
      avatar: row.avatar ?? null,
    }));
  },

  async latestForumLevels(ids) {
    const map = new Map<number, number>();
    if (ids.length === 0) return map;
    const rows = await select<{ userId: unknown; forumLevel: unknown }>(
      `SELECT DISTINCT ON ("userId") "userId", "forumLevel" FROM "UserActivityDays"
        WHERE "userId" IN (:ids) AND "forumLevel" IS NOT NULL
        ORDER BY "userId", day DESC`,
      { ids },
    );
    for (const row of rows) {
      const level = num(row.forumLevel);
      if (level >= 1 && level <= 4) map.set(num(row.userId), level);
    }
    return map;
  },
});
