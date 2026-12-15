import { randomUUID } from "node:crypto";
import { QueryTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";
import { recordDailyActivity } from "../../../userActivity/recordDailyActivity.js";
import { streakDays } from "../../core/domain/streaks.js";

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
  /** Retos del día distintos resueltos en el rango (opcional para no romper dobles de test). */
  challengesSolved?: UserCountMap;
  /** XP gastado en pistas del reto en el rango. */
  challengeHintXp?: UserCountMap;
}

export interface PublicLeaderboardUser {
  id: number;
  username: string;
  /** Solo para asociar con el foro: nunca se devuelve en respuestas públicas. */
  email: string;
  avatar: string | null;
}

export interface AppUserIdentityRow {
  id: number;
  username: string;
  email: string;
}

export interface IGamificationRepository {
  findUser(userId: number): Promise<GamificationUserRow | null>;
  listActiveUserIds(afterId: number, limit: number): Promise<number[]>;
  getBadgeCounts(userId: number, email: string): Promise<BadgeCounts>;
  listUserBadges(userId: number): Promise<UserBadgeRow[]>;
  /** Inserta si no existe. Devuelve true solo si la insertó este llamado. */
  awardBadge(userId: number, badgeId: string, awardedAt: Date): Promise<boolean>;
  /** Registra el día en "UserDailyActivity" (idempotente) y el nivel del foro si viene. */
  recordActivityDay(userId: number, day: string, forumLevel: number | null): Promise<void>;
  listActivityDays(userId: number): Promise<string[]>;
  getMonthlyRawData(range: {
    start: Date;
    end: Date;
    firstDay: string;
    nextMonthFirstDay: string;
  }): Promise<MonthlyRawData>;
  findActiveUsersByIds(ids: number[]): Promise<PublicLeaderboardUser[]>;
  latestForumLevels(ids: number[]): Promise<Map<number, number>>;
  /** Usuarios activos cuyo username o email (sin mayúsculas) está en las listas. */
  findUsersByForumIdentity(names: string[], emails: string[]): Promise<AppUserIdentityRow[]>;
  /** Nivel ya alcanzado con los umbrales anteriores (solo quien tiene fila en "UserLevelFloors"). */
  levelFloors(ids: number[]): Promise<Map<number, number>>;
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
    // La fila del día la crea recordDailyActivity (módulo userActivity); acá solo
    // se guarda el nivel del foro si lo hay.
    await recordDailyActivity(userId);
    if (forumLevel == null) return;
    await sequelize.query(
      `UPDATE "UserDailyActivity" SET "forumLevel" = :forumLevel
        WHERE "userId" = :userId AND "date" = CAST(:day AS date)`,
      { replacements: { userId, day, forumLevel } },
    );
  },

  async listActivityDays(userId) {
    // Racha: días con actividad en la app + días en que jugó el reto del día.
    const [activity, challenge] = await Promise.all([
      select<{ day: unknown }>(
        `SELECT "date" AS day FROM "UserDailyActivity" WHERE "userId" = :userId ORDER BY "date" ASC`,
        { userId },
      ),
      select<{ day: unknown }>(
        `SELECT "day" AS day FROM "ChallengeAttempts" WHERE "userId" = :userId AND attempts > 0`,
        { userId },
      ).catch(() => [] as { day: unknown }[]),
    ]);
    return streakDays(
      activity.map((row) => toDayString(row.day)),
      challenge.map((row) => toDayString(row.day)),
    );
  },

  async getMonthlyRawData({ start, end, firstDay, nextMonthFirstDay }) {
    const replacements = { start, end, firstDay, nextMonthFirstDay };
    const [raffles, connections, events, badges, days, challenges, hintXp] = await Promise.all([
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
        `SELECT "userId", "date" AS day FROM "UserDailyActivity"
          WHERE "date" >= :firstDay AND "date" < :nextMonthFirstDay`,
        replacements,
      ),
      // Retos distintos: uno que se repite al rotar el banco no vuelve a sumar en el mes.
      select<{ userId: unknown; n: unknown }>(
        `SELECT "userId", COUNT(DISTINCT "challengeId") AS n FROM "ChallengeAttempts"
          WHERE correct = true AND "solvedAt" >= :start AND "solvedAt" < :end
          GROUP BY "userId"`,
        replacements,
      ).catch((error) => {
        console.warn("[GAMIFICATION] Sin datos del reto del día:", error instanceof Error ? error.message : error);
        return [] as { userId: unknown; n: unknown }[];
      }),
      // XP gastado en pistas del reto (se descuenta del total).
      select<{ userId: unknown; n: unknown }>(
        `SELECT "userId", SUM(cost) AS n FROM "ChallengeHintUnlocks"
          WHERE "createdAt" >= :start AND "createdAt" < :end
          GROUP BY "userId"`,
        replacements,
      ).catch((error) => {
        console.warn("[GAMIFICATION] Sin datos de pistas del reto:", error instanceof Error ? error.message : error);
        return [] as { userId: unknown; n: unknown }[];
      }),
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
      challengesSolved: toCountMap(challenges),
      challengeHintXp: toCountMap(hintXp),
    };
  },

  async findActiveUsersByIds(ids) {
    if (ids.length === 0) return [];
    const rows = await select<PublicLeaderboardUser>(
      `SELECT id, username, email, avatar FROM "Users" WHERE status = true AND id IN (:ids)`,
      { ids },
    );
    return rows.map((row) => ({
      id: num(row.id),
      username: String(row.username ?? ""),
      email: String(row.email ?? ""),
      avatar: row.avatar ?? null,
    }));
  },

  async levelFloors(ids) {
    const map = new Map<number, number>();
    const clean = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
    if (clean.length === 0) return map;
    const rows = await select<{ userId: unknown; level: unknown }>(
      `SELECT "userId", level FROM "UserLevelFloors" WHERE "userId" IN (:ids)`,
      { ids: clean },
    );
    for (const row of rows) {
      const userId = num(row.userId);
      const level = num(row.level);
      if (userId > 0 && level > 0) map.set(userId, level);
    }
    return map;
  },

  async latestForumLevels(ids) {
    const map = new Map<number, number>();
    if (ids.length === 0) return map;
    const rows = await select<{ userId: unknown; forumLevel: unknown }>(
      `SELECT DISTINCT ON ("userId") "userId", "forumLevel" FROM "UserDailyActivity"
        WHERE "userId" IN (:ids) AND "forumLevel" IS NOT NULL
        ORDER BY "userId", "date" DESC`,
      { ids },
    );
    for (const row of rows) {
      const level = num(row.forumLevel);
      if (level >= 1 && level <= 4) map.set(num(row.userId), level);
    }
    return map;
  },

  async findUsersByForumIdentity(names, emails) {
    const cleanNames = [...new Set(names.map((n) => String(n ?? "").trim().toLowerCase()).filter(Boolean))];
    const cleanEmails = [...new Set(emails.map((e) => String(e ?? "").trim().toLowerCase()).filter(Boolean))];
    if (cleanNames.length === 0 && cleanEmails.length === 0) return [];
    // Listas vacías: un valor imposible para que el IN siga siendo válido.
    const rows = await select<{ id: unknown; username: unknown; email: unknown }>(
      `SELECT id, username, email FROM "Users"
        WHERE status = true
          AND (LOWER(username) IN (:names) OR LOWER(email) IN (:emails))`,
      {
        names: cleanNames.length ? cleanNames : ["//ninguno//"],
        emails: cleanEmails.length ? cleanEmails : ["//ninguno//"],
      },
    );
    return rows.map((row) => ({
      id: num(row.id),
      username: String(row.username ?? ""),
      email: String(row.email ?? ""),
    }));
  },
});
