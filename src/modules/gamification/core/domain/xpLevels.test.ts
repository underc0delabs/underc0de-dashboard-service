import { test } from "node:test";
import assert from "node:assert/strict";
import { computeLifetimeXp, LEGACY_LEVEL_MIN_XP, legacyLevelFromXp, LEVELS, levelFromXp } from "./xpLevels.js";
import { computeMonthlyPoints, FORUM_DAILY_CAP, forumPoints, rankUsers } from "./leaderboardPoints.js";

test("XP: el foro pesa más que todo lo demás", () => {
  const forumOnly = computeLifetimeXp({ forumPosts: 1 });
  const others = [
    computeLifetimeXp({ raffleEntries: 1 }).total,
    computeLifetimeXp({ connections: 1 }).total,
    computeLifetimeXp({ eventCheckins: 1 }).total,
    computeLifetimeXp({ badges: 1 }).total,
    computeLifetimeXp({ activeDays: 1 }).total,
  ];
  for (const value of others) assert.ok(forumOnly.total > value);
  assert.ok(computeLifetimeXp({ forumPosts: 1, forumTopics: 1 }).total > forumOnly.total);
});

test("XP: suma por fuente y no acepta basura ni más temas que mensajes", () => {
  const xp = computeLifetimeXp({ forumPosts: 10, forumTopics: 2, raffleEntries: 3, badges: 1, activeDays: 5 });
  assert.equal(xp.forum, 2 * 40 + 8 * 30);
  assert.equal(xp.total, xp.forum + 30 + 25 + 10);
  assert.equal(computeLifetimeXp({ forumPosts: -5, forumTopics: 99 }).total, 0);
  assert.equal(computeLifetimeXp({ forumPosts: 1, forumTopics: 99 }).forum, 40);
});

test("niveles: bordes, progreso y máximo", () => {
  assert.equal(levelFromXp(0).level, 1);
  assert.equal(levelFromXp(199).level, 1);
  assert.equal(levelFromXp(200).level, 2);
  assert.equal(levelFromXp(200).progress, 0);
  const mid = levelFromXp(450); // Newbie 200 → Aprendiz 700
  assert.equal(mid.level, 2);
  assert.equal(mid.progress, 50);
  assert.equal(mid.nextLevelXp, 700);
  const max = levelFromXp(10_000_000);
  assert.equal(max.level, LEVELS.length);
  assert.equal(max.nextLevelXp, null);
  assert.equal(max.progress, 100);
  assert.equal(levelFromXp("x").level, 1);
});

test("niveles: más exigentes que antes, mismos nombres y cantidad", () => {
  assert.equal(LEVELS.length, LEGACY_LEVEL_MIN_XP.length);
  assert.deepEqual(LEVELS.map((l) => l.key), [
    "script_kiddie", "newbie", "apprentice", "explorer", "bug_hunter",
    "pentester", "exploit_dev", "red_teamer", "elite", "legend",
  ]);
  for (let i = 1; i < LEVELS.length; i++) {
    assert.ok(LEVELS[i].minXp > LEVELS[i - 1].minXp);
    const ratio = LEVELS[i].minXp / LEGACY_LEVEL_MIN_XP[i];
    assert.ok(ratio >= 1.3 && ratio <= 2, `nivel ${i + 1}: x${ratio}`);
  }
});

test("niveles: el piso (nivel ya alcanzado) se respeta sin pasar el máximo", () => {
  assert.equal(legacyLevelFromXp(150), 2);
  assert.equal(legacyLevelFromXp(1_563), 4);
  assert.equal(legacyLevelFromXp(80_000), 10);
  assert.equal(levelFromXp(1_563).level, 3);
  const kept = levelFromXp(1_563, legacyLevelFromXp(1_563));
  assert.equal(kept.level, 4);
  assert.equal(kept.progress, 0);
  assert.equal(kept.levelXp, 1_800);
  assert.equal(kept.nextLevelXp, 4_000);
  // Un piso menor al nivel actual no cambia nada; uno fuera de rango se recorta.
  assert.deepEqual(levelFromXp(5_000, 2), levelFromXp(5_000));
  assert.equal(levelFromXp(0, 99).level, LEVELS.length);
  assert.equal(levelFromXp(0, -3).level, 1);
  assert.equal(levelFromXp(0, Number.NaN).level, 1);
});

test("ranking: el foro cuenta hasta el tope diario, primero los temas", () => {
  assert.equal(forumPoints([{ day: "2026-12-01", topics: 1, messages: 3 }]), 40 + 2 * 30);
  const spam = forumPoints([{ day: "2026-12-01", topics: 0, messages: 500 }]);
  assert.equal(spam, FORUM_DAILY_CAP * 30);
  const twoDays = forumPoints([
    { day: "2026-12-01", topics: 0, messages: 500 },
    { day: "2026-12-02", topics: 0, messages: 1 },
  ]);
  assert.equal(twoDays, FORUM_DAILY_CAP * 30 + 30);
  assert.equal(computeMonthlyPoints({ forumDays: [{ day: "2026-12-01", topics: 0, messages: 1 }] }).forum, 30);
});

test("ranking: en empate gana quien tiene más puntos del foro", () => {
  const ranked = rankUsers([
    { userId: 1, username: "a", points: 100, forumPoints: 0 },
    { userId: 2, username: "b", points: 100, forumPoints: 60 },
    { userId: 3, username: "c", points: 100, forumPoints: 60 },
  ]);
  assert.deepEqual(ranked.map((r) => [r.userId, r.position]), [[2, 1], [3, 1], [1, 3]]);
});

test("XP: los retos del día resueltos suman al nivel", () => {
  const xp = computeLifetimeXp({ challengesSolved: 4 });
  assert.equal(xp.challenges, 4 * 15);
  assert.equal(xp.total, 60);
  assert.ok(computeLifetimeXp({ forumPosts: 1 }).total > computeLifetimeXp({ challengesSolved: 1 }).total);
});

test("XP: las pistas del reto se descuentan y el total nunca es negativo", () => {
  const xp = computeLifetimeXp({ challengesSolved: 2, challengeHintXp: 8 });
  assert.equal(xp.challenges, 30);
  assert.equal(xp.challengeHints, 8);
  assert.equal(xp.total, 22);
  assert.equal(computeLifetimeXp({ challengeHintXp: 8 }).total, 0);
  assert.equal(computeLifetimeXp({ activeDays: 1, challengeHintXp: -5 }).total, computeLifetimeXp({ activeDays: 1 }).total);
});
