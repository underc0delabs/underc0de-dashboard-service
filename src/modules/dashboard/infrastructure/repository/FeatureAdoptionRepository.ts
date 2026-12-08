import { QueryTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";
import { TZ } from "./DashboardStatsRepository.js";

/**
 * Adopción de las funciones nuevas de la app (solo lectura), para el panel de métricas.
 * Compatible con Postgres 9.2 (prod): sin FILTER, LATERAL, jsonb ni json_array_length
 * (llegó en 9.3); los JSON se comparan como texto.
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

/** JSON con contenido (no null, ni [] ni {}). */
const jsonFilled = (col: string) =>
  `(${col} IS NOT NULL AND ${col}::text NOT IN ('null', '[]', '{}', '""'))`;
const textFilled = (col: string) => `(NULLIF(TRIM(${col}), '') IS NOT NULL)`;

export interface FeatureAdoptionRaw {
  referrals: {
    total: number;
    last30: number;
    inviters: number;
    byMonth: Array<{ month: string; count: number }>;
    topInviters: Array<{ userId: number; username: string | null; invites: number }>;
  };
  notifications: {
    campaigns: Array<{ source: string; campaigns: number; recipients: number; pushSent: number; pushFailed: number }>;
    inboxByType: Array<{ type: string; delivered: number; read: number }>;
    optOut: { users: number; raffles: number; benefits: number; events: number; forum: number };
    invalidTokensRemoved: number;
  };
  badges: {
    usersWithBadges: number;
    awarded: number;
    awardedLast30: number;
    byBadge: Array<{ badgeId: string; users: number }>;
  };
  forum: { savedPosts: number; usersSaving: number; followedTopics: number; usersFollowing: number };
  professionalProfile: {
    withAny: number;
    withHeadline: number;
    withSkills: number;
    withGithub: number;
    withLinkedin: number;
    withCertifications: number;
  };
  wallet: { applePasses: number; googlePasses: number };
  raffleBonus: Array<{ reason: string; users: number; entries: number }>;
  streaks: { active7Plus: number };
}

export interface IFeatureAdoptionRepository {
  adoption(fromMonthStart: string, today: string): Promise<FeatureAdoptionRaw>;
}

export const FeatureAdoptionRepository = (): IFeatureAdoptionRepository => ({
  async adoption(fromMonthStart, today) {
    const last30 = `("createdAt" AT TIME ZONE :tz)::date > CAST(:today AS date) - 30`;

    const [
      [ref],
      refByMonth,
      topInviters,
      campaigns,
      inboxByType,
      [optOut],
      [badgeTotals],
      byBadge,
      [forum],
      [prof],
      [wallet],
      raffleBonus,
      [streaks],
    ] = await Promise.all([
      select(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN ${last30} THEN 1 ELSE 0 END) AS last30,
                COUNT(DISTINCT "inviterId") AS inviters
         FROM "UserReferrals"`,
        { today }
      ),
      select(
        `SELECT to_char(("createdAt" AT TIME ZONE :tz), 'YYYY-MM') AS month, COUNT(*) AS count
         FROM "UserReferrals"
         WHERE ("createdAt" AT TIME ZONE :tz)::date >= CAST(:from AS date)
         GROUP BY 1 ORDER BY 1`,
        { from: fromMonthStart }
      ),
      select(
        `SELECT r."inviterId" AS "userId", u.username, COUNT(*) AS invites
         FROM "UserReferrals" r LEFT JOIN "Users" u ON u.id = r."inviterId"
         GROUP BY r."inviterId", u.username
         ORDER BY invites DESC, r."inviterId" LIMIT 10`
      ),
      select(
        `SELECT source, COUNT(*) AS campaigns,
                COALESCE(SUM("recipientCount"), 0) AS recipients,
                COALESCE(SUM("pushSentCount"), 0) AS "pushSent",
                COALESCE(SUM("pushFailedCount"), 0) AS "pushFailed",
                COALESCE(SUM("invalidTokensRemoved"), 0) AS "invalidRemoved"
         FROM "PushNotifications"
         WHERE ${last30}
         GROUP BY source ORDER BY source`,
        { today }
      ),
      select(
        `SELECT type, COUNT(*) AS delivered,
                SUM(CASE WHEN "readAt" IS NOT NULL THEN 1 ELSE 0 END) AS read
         FROM "UserNotifications"
         WHERE ${last30}
         GROUP BY type ORDER BY delivered DESC`,
        { today }
      ),
      select(
        `SELECT COUNT(*) AS users,
                SUM(CASE WHEN NOT raffles THEN 1 ELSE 0 END) AS raffles,
                SUM(CASE WHEN NOT benefits THEN 1 ELSE 0 END) AS benefits,
                SUM(CASE WHEN NOT events THEN 1 ELSE 0 END) AS events,
                SUM(CASE WHEN NOT forum THEN 1 ELSE 0 END) AS forum
         FROM "UserNotificationPreferences"
         WHERE NOT (raffles AND benefits AND events AND forum)`
      ),
      select(
        `SELECT COUNT(DISTINCT "userId") AS users, COUNT(*) AS awarded,
                SUM(CASE WHEN ("awardedAt" AT TIME ZONE :tz)::date > CAST(:today AS date) - 30 THEN 1 ELSE 0 END) AS last30
         FROM "UserBadges"`,
        { today }
      ),
      select(`SELECT "badgeId", COUNT(*) AS users FROM "UserBadges" GROUP BY "badgeId" ORDER BY users DESC`),
      select(
        `SELECT (SELECT COUNT(*) FROM "SavedPosts") AS saved,
                (SELECT COUNT(DISTINCT "userId") FROM "SavedPosts") AS "usersSaving",
                (SELECT COUNT(*) FROM "FollowedTopics") AS followed,
                (SELECT COUNT(DISTINCT "userId") FROM "FollowedTopics") AS "usersFollowing"`
      ),
      select(
        `SELECT
           SUM(CASE WHEN ${textFilled("u.headline")} OR ${textFilled("u.bio")} OR ${jsonFilled("u.skills")}
                      OR ${textFilled('u."githubUrl"')} OR ${textFilled('u."linkedinUrl"')}
                      OR ${textFilled('u."websiteUrl"')} OR ${jsonFilled("u.certifications")} THEN 1 ELSE 0 END) AS "withAny",
           SUM(CASE WHEN ${textFilled("u.headline")} THEN 1 ELSE 0 END) AS "withHeadline",
           SUM(CASE WHEN ${jsonFilled("u.skills")} THEN 1 ELSE 0 END) AS "withSkills",
           SUM(CASE WHEN ${textFilled('u."githubUrl"')} THEN 1 ELSE 0 END) AS "withGithub",
           SUM(CASE WHEN ${textFilled('u."linkedinUrl"')} THEN 1 ELSE 0 END) AS "withLinkedin",
           SUM(CASE WHEN ${jsonFilled("u.certifications")} THEN 1 ELSE 0 END) AS "withCertifications"
         FROM "Users" u`
      ),
      select(
        `SELECT COUNT(*) AS apple, SUM(CASE WHEN "googleObjectIssued" THEN 1 ELSE 0 END) AS google
         FROM "WalletPasses"`
      ),
      select(
        `SELECT reason, COUNT(DISTINCT "userId") AS users, COALESCE(SUM(entries), 0) AS entries
         FROM "RaffleBonusEntries" GROUP BY reason ORDER BY entries DESC`
      ),
      // Usuarios con racha de 7+ días seguidos que termina hoy o ayer: el día de hace 6 días
      // (desde el último activo) también tiene actividad y hay 7 días distintos en esa ventana.
      select(
        `SELECT COUNT(*) AS "active7Plus" FROM (
           SELECT a."userId"
           FROM "UserDailyActivity" a
           JOIN (
             SELECT "userId", MAX("date") AS last FROM "UserDailyActivity"
             WHERE "date" >= CAST(:today AS date) - 1 GROUP BY "userId"
           ) l ON l."userId" = a."userId"
           WHERE a."date" BETWEEN l.last - 6 AND l.last
           GROUP BY a."userId" HAVING COUNT(DISTINCT a."date") = 7
         ) t`,
        { today }
      ),
    ]);

    return {
      referrals: {
        total: num(ref?.total),
        last30: num(ref?.last30),
        inviters: num(ref?.inviters),
        byMonth: refByMonth.map((r: any) => ({ month: r.month, count: num(r.count) })),
        topInviters: topInviters.map((r: any) => ({
          userId: num(r.userId),
          username: r.username ?? null,
          invites: num(r.invites),
        })),
      },
      notifications: {
        campaigns: campaigns.map((r: any) => ({
          source: String(r.source ?? "manual"),
          campaigns: num(r.campaigns),
          recipients: num(r.recipients),
          pushSent: num(r.pushSent),
          pushFailed: num(r.pushFailed),
        })),
        inboxByType: inboxByType.map((r: any) => ({
          type: String(r.type),
          delivered: num(r.delivered),
          read: num(r.read),
        })),
        optOut: {
          users: num(optOut?.users),
          raffles: num(optOut?.raffles),
          benefits: num(optOut?.benefits),
          events: num(optOut?.events),
          forum: num(optOut?.forum),
        },
        invalidTokensRemoved: campaigns.reduce((acc: number, r: any) => acc + num(r.invalidRemoved), 0),
      },
      badges: {
        usersWithBadges: num(badgeTotals?.users),
        awarded: num(badgeTotals?.awarded),
        awardedLast30: num(badgeTotals?.last30),
        byBadge: byBadge.map((r: any) => ({ badgeId: String(r.badgeId), users: num(r.users) })),
      },
      forum: {
        savedPosts: num(forum?.saved),
        usersSaving: num(forum?.usersSaving),
        followedTopics: num(forum?.followed),
        usersFollowing: num(forum?.usersFollowing),
      },
      professionalProfile: {
        withAny: num(prof?.withAny),
        withHeadline: num(prof?.withHeadline),
        withSkills: num(prof?.withSkills),
        withGithub: num(prof?.withGithub),
        withLinkedin: num(prof?.withLinkedin),
        withCertifications: num(prof?.withCertifications),
      },
      wallet: { applePasses: num(wallet?.apple), googlePasses: num(wallet?.google) },
      raffleBonus: raffleBonus.map((r: any) => ({
        reason: String(r.reason),
        users: num(r.users),
        entries: num(r.entries),
      })),
      streaks: { active7Plus: num(streaks?.active7Plus) },
    };
  },
});
