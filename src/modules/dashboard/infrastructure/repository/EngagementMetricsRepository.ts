import { QueryTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";
import { TZ } from "./DashboardStatsRepository.js";

/**
 * Consultas (solo lectura) de uso de la app sobre "UserDailyActivity".
 * Compatibles con Postgres 9.2: sin FILTER/LATERAL; COUNT(DISTINCT CASE ...) y EXISTS.
 * Todas filtran por "date" (índice user_daily_activity_date_idx) o por la PK (userId, date).
 */
const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}) =>
  sequelize.query(sql, {
    type: QueryTypes.SELECT,
    replacements: { tz: TZ, ...replacements },
  }) as Promise<T[]>;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Perfil completo: mismos campos que pide la app (isProfileIncomplete). */
const PROFILE_COMPLETE_SQL = `(
  NULLIF(TRIM(u.name), '') IS NOT NULL AND NULLIF(TRIM(u.lastname), '') IS NOT NULL
  AND NULLIF(TRIM(u.phone), '') IS NOT NULL AND u.birthday IS NOT NULL
  AND NULLIF(TRIM(u.country), '') IS NOT NULL AND NULLIF(TRIM(u.province), '') IS NOT NULL
)`;
const WITH_PUSH_SQL = `(u."fcmToken" IS NOT NULL AND u."fcmToken" <> '')`;

export interface IEngagementMetricsRepository {
  trackingStart(): Promise<string | null>;
  dailyActive(from: string, to: string): Promise<Array<{ date: string; users: number }>>;
  activeUserIds(from: string, to: string): Promise<number[]>;
  distinctActive(from: string, to: string): Promise<number>;
  monthlyActive(fromMonthStart: string): Promise<Array<{ month: string; users: number }>>;
  retentionCohorts(sinceDate: string): Promise<Array<{ cohort: string; size: number; d7: number; d30: number }>>;
  usersSnapshot(activeFrom: string, activeTo: string): Promise<{
    total: number;
    profileComplete: number;
    withPush: number;
    activeProfileComplete: number;
    activeWithPush: number;
  }>;
  raffleParticipantsByMonth(fromMonthStart: string): Promise<Array<{ month: string; users: number }>>;
}

export const EngagementMetricsRepository = (): IEngagementMetricsRepository => ({
  async trackingStart() {
    const [row] = await select(`SELECT to_char(MIN("date"), 'YYYY-MM-DD') AS start FROM "UserDailyActivity"`);
    return row?.start ?? null;
  },

  async dailyActive(from, to) {
    const rows = await select(
      `SELECT to_char("date", 'YYYY-MM-DD') AS date, COUNT(*) AS users
       FROM "UserDailyActivity"
       WHERE "date" BETWEEN CAST(:from AS date) AND CAST(:to AS date)
       GROUP BY "date" ORDER BY "date"`,
      { from, to }
    );
    return rows.map((r: any) => ({ date: r.date, users: num(r.users) }));
  },

  async activeUserIds(from, to) {
    const rows = await select(
      `SELECT DISTINCT "userId" AS id FROM "UserDailyActivity"
       WHERE "date" BETWEEN CAST(:from AS date) AND CAST(:to AS date)`,
      { from, to }
    );
    return rows.map((r: any) => num(r.id));
  },

  async distinctActive(from, to) {
    const [row] = await select(
      `SELECT COUNT(DISTINCT "userId") AS users FROM "UserDailyActivity"
       WHERE "date" BETWEEN CAST(:from AS date) AND CAST(:to AS date)`,
      { from, to }
    );
    return num(row?.users);
  },

  async monthlyActive(fromMonthStart) {
    const rows = await select(
      `SELECT to_char(date_trunc('month', "date"), 'YYYY-MM') AS month, COUNT(DISTINCT "userId") AS users
       FROM "UserDailyActivity"
       WHERE "date" >= CAST(:from AS date)
       GROUP BY 1 ORDER BY 1`,
      { from: fromMonthStart }
    );
    return rows.map((r: any) => ({ month: r.month, users: num(r.users) }));
  },

  async retentionCohorts(sinceDate) {
    // Día de alta en hora argentina; cohorte = lunes de esa semana (date_trunc('week')).
    // EXISTS usa la PK (userId, date): un range scan corto por usuario.
    const rows = await select(
      `SELECT to_char(date_trunc('week', s.signup), 'YYYY-MM-DD') AS cohort,
              COUNT(*) AS size,
              SUM(CASE WHEN EXISTS (
                SELECT 1 FROM "UserDailyActivity" a
                WHERE a."userId" = s.id AND a."date" BETWEEN s.signup + 7 AND s.signup + 13
              ) THEN 1 ELSE 0 END) AS d7,
              SUM(CASE WHEN EXISTS (
                SELECT 1 FROM "UserDailyActivity" a
                WHERE a."userId" = s.id AND a."date" BETWEEN s.signup + 30 AND s.signup + 36
              ) THEN 1 ELSE 0 END) AS d30
       FROM (
         SELECT u.id, CAST(u."createdAt" AT TIME ZONE :tz AS date) AS signup
         FROM "Users" u
         WHERE u."createdAt" AT TIME ZONE :tz >= CAST(:since AS date)
       ) s
       GROUP BY 1 ORDER BY 1`,
      { since: sinceDate }
    );
    return rows.map((r: any) => ({
      cohort: r.cohort,
      size: num(r.size),
      d7: num(r.d7),
      d30: num(r.d30),
    }));
  },

  async usersSnapshot(activeFrom, activeTo) {
    const [row] = await select(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN ${PROFILE_COMPLETE_SQL} THEN 1 ELSE 0 END) AS "profileComplete",
              SUM(CASE WHEN ${WITH_PUSH_SQL} THEN 1 ELSE 0 END) AS "withPush",
              SUM(CASE WHEN act.id IS NOT NULL AND ${PROFILE_COMPLETE_SQL} THEN 1 ELSE 0 END) AS "activeProfileComplete",
              SUM(CASE WHEN act.id IS NOT NULL AND ${WITH_PUSH_SQL} THEN 1 ELSE 0 END) AS "activeWithPush"
       FROM "Users" u
       LEFT JOIN (
         SELECT DISTINCT "userId" AS id FROM "UserDailyActivity"
         WHERE "date" BETWEEN CAST(:from AS date) AND CAST(:to AS date)
       ) act ON act.id = u.id`,
      { from: activeFrom, to: activeTo }
    );
    return {
      total: num(row?.total),
      profileComplete: num(row?.profileComplete),
      withPush: num(row?.withPush),
      activeProfileComplete: num(row?.activeProfileComplete),
      activeWithPush: num(row?.activeWithPush),
    };
  },

  async raffleParticipantsByMonth(fromMonthStart) {
    const rows = await select(
      `SELECT to_char(date_trunc('month', rp."enteredAt" AT TIME ZONE :tz), 'YYYY-MM') AS month,
              COUNT(DISTINCT rp."userId") AS users
       FROM "RaffleParticipants" rp
       WHERE rp."enteredAt" AT TIME ZONE :tz >= CAST(:from AS date)
       GROUP BY 1 ORDER BY 1`,
      { from: fromMonthStart }
    );
    return rows.map((r: any) => ({ month: r.month, users: num(r.users) }));
  },
});
