import test from "node:test";
import assert from "node:assert/strict";
import { GetEngagementMetricsAction } from "./GetEngagementMetricsAction.js";

/**
 * Datos sintéticos: 10 usuarios, 4 activos en los últimos 30 días, 2 PRO (uno activo).
 * "Hoy" = 2026-12-14 (hora argentina).
 */
const now = new Date("2026-12-14T15:00:00Z");
const calls: Record<string, unknown[]> = {};
const spy = <T>(name: string, value: T) => async (...args: unknown[]) => {
  calls[name] = args;
  return value;
};

const repository: any = {
  trackingStart: spy("trackingStart", "2026-10-01"),
  dailyActive: spy("dailyActive", [
    { date: "2026-12-12", users: 3 },
    { date: "2026-12-13", users: 2 },
    { date: "2026-12-14", users: 1 },
  ]),
  activeUserIds: spy("activeUserIds", [1, 2, 3, 4]),
  distinctActive: spy("distinctActive", 3),
  monthlyActive: spy("monthlyActive", [
    { month: "2026-11", users: 5 },
    { month: "2026-12", users: 4 },
  ]),
  retentionCohorts: spy("retentionCohorts", [{ cohort: "2026-10-05", size: 4, d7: 2, d30: 1 }]),
  usersSnapshot: spy("usersSnapshot", {
    total: 10,
    profileComplete: 2,
    withPush: 3,
    activeProfileComplete: 1,
    activeWithPush: 2,
  }),
  raffleParticipantsByMonth: spy("raffleParticipantsByMonth", [{ month: "2026-12", users: 1 }]),
};
const userRepository: any = {
  listSubscriptionCandidates: async () => [
    { id: 1, vip: true },
    { id: 9, vip: true },
    { id: 5, vip: false },
  ],
};

test("arma las métricas a partir de los conteos del repositorio", async () => {
  const action = GetEngagementMetricsAction(repository, userRepository);
  const m: any = await action.execute({ now });

  assert.equal(m.today, "2026-12-14");
  assert.deepEqual(calls.activeUserIds, ["2026-11-15", "2026-12-14"]); // MAU: 30 días
  assert.deepEqual(calls.distinctActive, ["2026-12-08", "2026-12-14"]); // WAU: 7 días
  assert.deepEqual(calls.retentionCohorts, ["2026-09-28"]); // desde el lunes de la semana en que empezó el registro
  assert.deepEqual(calls.monthlyActive, ["2026-07-01"]); // 6 meses

  assert.equal(m.active.dauToday, 1);
  assert.equal(m.active.dauYesterday, 2);
  assert.equal(m.active.wau, 3);
  assert.equal(m.active.mau, 4);
  assert.equal(m.active.stickiness, 50);
  assert.equal(m.active.daily.length, 30);
  assert.equal(m.active.monthly.length, 6);

  assert.equal(m.retention.d7, 50);
  assert.equal(m.retention.d30, 25);

  assert.equal(m.profile.completePct, 20);
  assert.equal(m.profile.activeCompletePct, 25);
  assert.equal(m.push.withTokenPct, 30);
  assert.equal(m.push.activeWithTokenPct, 50);
  assert.equal(m.pro.total, 2);
  assert.equal(m.pro.conversionPct, 20);
  assert.equal(m.pro.active, 1);
  assert.equal(m.pro.activeConversionPct, 25);

  assert.deepEqual(m.raffles.currentMonth, { month: "2026-12", participants: 1, mau: 4, rate: 25 });
  assert.equal(m.raffles.byMonth[0].rate, null); // julio: antes del registro
});

test("sin actividad registrada no consulta cohortes ni inventa retención", async () => {
  const empty: any = {
    ...repository,
    trackingStart: async () => null,
    dailyActive: async () => [],
    activeUserIds: async () => [],
    distinctActive: async () => 0,
    monthlyActive: async () => [],
    retentionCohorts: async () => {
      throw new Error("no debería consultarse");
    },
  };
  const m: any = await GetEngagementMetricsAction(empty, userRepository).execute({ now });
  assert.equal(m.active.mau, 0);
  assert.equal(m.active.stickiness, null);
  assert.equal(m.retention.d7, null);
  assert.equal(m.pro.activeConversionPct, null);
});
