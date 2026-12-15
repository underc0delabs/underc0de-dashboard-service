import assert from "node:assert/strict";
import test from "node:test";
import {
  computeMonthlyPoints,
  forumLevelFromProgress,
  LEADERBOARD_POINTS,
  rankUsers,
  streakBonusPoints,
} from "./leaderboardPoints.js";

const daysRange = (from: number, to: number, month = "2026-12") =>
  Array.from({ length: to - from + 1 }, (_, i) =>
    `${month}-${String(from + i).padStart(2, "0")}`,
  );

test("sin actividad = 0 puntos", () => {
  assert.equal(computeMonthlyPoints({}).total, 0);
});

test("suma cada acción con su peso", () => {
  const result = computeMonthlyPoints({
    raffleEntries: 3,
    connections: 2,
    eventCheckins: 1,
    badges: 2,
    activeDays: ["2026-12-01", "2026-12-03"],
  });
  assert.equal(result.raffles, 3 * LEADERBOARD_POINTS.raffleEntry);
  assert.equal(result.connections, 2 * LEADERBOARD_POINTS.connection);
  assert.equal(result.events, LEADERBOARD_POINTS.eventCheckin);
  assert.equal(result.badges, 2 * LEADERBOARD_POINTS.badge);
  assert.equal(result.activeDays, 2 * LEADERBOARD_POINTS.activeDay);
  assert.equal(result.streakBonus, 0);
  assert.equal(result.total, 30 + 30 + 20 + 50 + 4);
});

test("días activos duplicados cuentan una vez", () => {
  const result = computeMonthlyPoints({ activeDays: ["2026-12-01", "2026-12-01"] });
  assert.equal(result.activeDays, LEADERBOARD_POINTS.activeDay);
});

test("valores negativos o inválidos se ignoran", () => {
  const result = computeMonthlyPoints({
    raffleEntries: -4,
    connections: Number.NaN,
    eventCheckins: "2" as unknown as number,
  });
  assert.equal(result.total, 2 * LEADERBOARD_POINTS.eventCheckin);
});

test("bono de racha: 1 por cada 7 días seguidos", () => {
  assert.equal(streakBonusPoints(daysRange(1, 6)), 0);
  assert.equal(streakBonusPoints(daysRange(1, 7)), LEADERBOARD_POINTS.streakWeekBonus);
  assert.equal(streakBonusPoints(daysRange(1, 14)), 2 * LEADERBOARD_POINTS.streakWeekBonus);
  // Dos tramos de 7 separados por un hueco: 2 bonos.
  assert.equal(
    streakBonusPoints([...daysRange(1, 7), ...daysRange(10, 16)]),
    2 * LEADERBOARD_POINTS.streakWeekBonus,
  );
  // Un tramo de 6 + uno de 6 no suma bono.
  assert.equal(streakBonusPoints([...daysRange(1, 6), ...daysRange(8, 13)]), 0);
});

test("mes completo de 31 días seguidos", () => {
  const result = computeMonthlyPoints({ activeDays: daysRange(1, 31) });
  assert.equal(result.activeDays, 31 * LEADERBOARD_POINTS.activeDay);
  assert.equal(result.streakBonus, 4 * LEADERBOARD_POINTS.streakWeekBonus);
});

test("rankUsers: ordena por puntos, empates comparten puesto y desempata por username", () => {
  const ranked = rankUsers([
    { userId: 1, username: "zeta", points: 50 },
    { userId: 2, username: "alfa", points: 50 },
    { userId: 3, username: "beta", points: 80 },
    { userId: 4, username: "gamma", points: 10 },
    { userId: 5, username: "cero", points: 0 },
  ]);
  assert.deepEqual(
    ranked.map((u) => [u.username, u.position]),
    [
      ["beta", 1],
      ["alfa", 2],
      ["zeta", 2],
      ["gamma", 4],
    ],
  );
});

test("forumLevelFromProgress replica los cortes de la app", () => {
  assert.equal(forumLevelFromProgress(0), 1);
  assert.equal(forumLevelFromProgress(25), 1);
  assert.equal(forumLevelFromProgress(25.1), 2);
  assert.equal(forumLevelFromProgress(50), 2);
  assert.equal(forumLevelFromProgress(75), 3);
  assert.equal(forumLevelFromProgress(140), 4);
  assert.equal(forumLevelFromProgress("abc"), null);
});

test("reto del día: cada reto resuelto suma lo mismo para FREE y PRO, y menos que el foro", () => {
  const result = computeMonthlyPoints({ challengesSolved: 3 });
  assert.equal(result.challenges, 3 * LEADERBOARD_POINTS.challengeSolved);
  assert.equal(result.total, result.challenges);
  assert.ok(LEADERBOARD_POINTS.challengeSolved < LEADERBOARD_POINTS.forumReply);
  assert.equal(computeMonthlyPoints({ challengesSolved: -2 }).total, 0);
});

test("ranking: las pistas del mes se descuentan sin bajar de 0", () => {
  const r = computeMonthlyPoints({ challengesSolved: 1, challengeHintXp: 3 });
  assert.equal(r.challengeHints, 3);
  assert.equal(r.total, 12);
  assert.equal(computeMonthlyPoints({ challengeHintXp: 5 }).total, 0);
});
