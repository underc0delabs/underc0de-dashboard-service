import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { dateKeyIn } from "../../../userActivity/core/dailyActivityRecorder.js";
import type { IEngagementMetricsRepository } from "../../infrastructure/repository/EngagementMetricsRepository.js";
import { TZ } from "../../infrastructure/repository/DashboardStatsRepository.js";
import type { IFeatureAdoptionRepository } from "../../infrastructure/repository/FeatureAdoptionRepository.js";
import { findBadge } from "../../../gamification/core/domain/badgeCatalog.js";
import { lastMonths } from "./GetDashboardStatsAction.js";
import {
  addDays,
  averageCompletedDays,
  buildRaffleParticipation,
  buildRetention,
  countIntersection,
  fillDailySeries,
  mondayOf,
  pct,
  RETENTION_WINDOWS,
} from "../domain/engagementMetrics.js";

const DAILY_DAYS = 30;
const MONTHS = 6;
const COHORT_WEEKS = 16;
const CACHE_MS = 5 * 60_000;

export interface IGetEngagementMetricsAction {
  execute(options?: { fresh?: boolean; now?: Date }): Promise<unknown>;
}

/**
 * Métricas de uso para el panel: DAU/WAU/MAU, retención D7/D30 por cohorte semanal de alta,
 * % perfil completo, % con push, conversión a PRO y participación en sorteos.
 * Ventanas "rolling" (WAU = últimos 7 días incluido hoy; MAU = últimos 30).
 */
export const GetEngagementMetricsAction = (
  repository: IEngagementMetricsRepository,
  userRepository: IUserRepository,
  adoptionRepository?: IFeatureAdoptionRepository
): IGetEngagementMetricsAction => {
  let cache: { at: number; data: unknown } | null = null;

  const compute = async (now: Date) => {
    const today = dateKeyIn(now, TZ);
    const yesterday = addDays(today, -1);
    const wauFrom = addDays(today, -6);
    const mauFrom = addDays(today, -29);
    const months = lastMonths(MONTHS, now);
    const firstMonthStart = `${months[0]}-01`;

    const trackingStart = await repository.trackingStart();
    const cohortSince = mondayOf(
      trackingStart && trackingStart > addDays(today, -7 * COHORT_WEEKS)
        ? trackingStart
        : addDays(today, -7 * COHORT_WEEKS)
    );

    const [daily, mauIds, wau, monthly, cohorts, snapshot, raffleRows, candidates, adoptionRaw] = await Promise.all([
      repository.dailyActive(addDays(today, -(DAILY_DAYS - 1)), today),
      repository.activeUserIds(mauFrom, today),
      repository.distinctActive(wauFrom, today),
      repository.monthlyActive(firstMonthStart),
      trackingStart ? repository.retentionCohorts(cohortSince) : Promise.resolve([]),
      repository.usersSnapshot(mauFrom, today),
      repository.raffleParticipantsByMonth(firstMonthStart),
      userRepository.listSubscriptionCandidates
        ? userRepository.listSubscriptionCandidates({})
        : Promise.resolve([]),
      adoptionRepository ? adoptionRepository.adoption(firstMonthStart, today) : Promise.resolve(null),
    ]);

    const dailySeries = fillDailySeries(today, DAILY_DAYS, daily);
    const dauToday = dailySeries[dailySeries.length - 1]?.users ?? 0;
    const dauYesterday = dailySeries[dailySeries.length - 2]?.users ?? 0;
    const mau = mauIds.length;

    // PRO: misma regla que el Dashboard (vip calculado por mapUserWithSubscriptionInfo).
    const proIds = (candidates as any[]).filter((u) => u?.vip).map((u) => Number(u.id));
    const activePro = countIntersection(proIds, mauIds);

    const retention = buildRetention(cohorts, today, trackingStart);
    const raffles = buildRaffleParticipation(months, raffleRows, monthly, trackingStart);
    const currentRaffle = raffles[raffles.length - 1];

    return {
      generatedAt: new Date().toISOString(),
      timezone: TZ,
      today,
      trackingStart,
      active: {
        dauToday,
        dauYesterday,
        dauAvg7: averageCompletedDays(dailySeries, 7),
        wau,
        mau,
        stickiness: pct(dauYesterday, mau),
        daily: dailySeries,
        monthly: months.map((month) => ({
          month,
          users: monthly.find((m) => m.month === month)?.users ?? 0,
        })),
      },
      retention: {
        windows: RETENTION_WINDOWS,
        d7: retention.d7Avg,
        d30: retention.d30Avg,
        cohorts: retention.cohorts,
      },
      profile: {
        total: snapshot.total,
        complete: snapshot.profileComplete,
        completePct: pct(snapshot.profileComplete, snapshot.total),
        activeComplete: snapshot.activeProfileComplete,
        activeCompletePct: pct(snapshot.activeProfileComplete, mau),
      },
      push: {
        withToken: snapshot.withPush,
        withTokenPct: pct(snapshot.withPush, snapshot.total),
        activeWithToken: snapshot.activeWithPush,
        activeWithTokenPct: pct(snapshot.activeWithPush, mau),
      },
      pro: {
        total: proIds.length,
        conversionPct: pct(proIds.length, snapshot.total),
        active: activePro,
        activeConversionPct: pct(activePro, mau),
      },
      raffles: {
        currentMonth: currentRaffle,
        byMonth: raffles,
      },
      adoption: adoptionRaw ? buildAdoption(adoptionRaw, months, snapshot.total) : null,
    };
  };

  return {
    async execute(options) {
      if (!options?.fresh && !options?.now && cache && Date.now() - cache.at < CACHE_MS) {
        return cache.data;
      }
      const data = await compute(options?.now ?? new Date());
      if (!options?.now) cache = { at: Date.now(), data };
      return data;
    },
  };
};

/** Agrega porcentajes y nombres legibles a los datos crudos de adopción. */
export const buildAdoption = (raw: any, months: string[], totalUsers: number) => {
  const inbox = raw.notifications.inboxByType;
  const delivered = inbox.reduce((a: number, r: any) => a + r.delivered, 0);
  const read = inbox.reduce((a: number, r: any) => a + r.read, 0);
  return {
    ...raw,
    referrals: {
      ...raw.referrals,
      byMonth: months.map((month) => ({
        month,
        count: raw.referrals.byMonth.find((m: any) => m.month === month)?.count ?? 0,
      })),
    },
    notifications: {
      ...raw.notifications,
      inbox: { delivered, read, readPct: pct(read, delivered) },
      inboxByType: inbox.map((r: any) => ({ ...r, readPct: pct(r.read, r.delivered) })),
    },
    badges: {
      ...raw.badges,
      usersWithBadgesPct: pct(raw.badges.usersWithBadges, totalUsers),
      byBadge: raw.badges.byBadge.map((b: any) => ({
        ...b,
        name: findBadge(b.badgeId)?.name ?? b.badgeId,
        pct: pct(b.users, totalUsers),
      })),
    },
    professionalProfile: {
      ...raw.professionalProfile,
      withAnyPct: pct(raw.professionalProfile.withAny, totalUsers),
    },
  };
};
