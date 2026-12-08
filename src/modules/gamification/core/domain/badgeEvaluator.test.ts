import assert from "node:assert/strict";
import test from "node:test";
import { BADGE_CATALOG } from "./badgeCatalog.js";
import {
  accountAgeDays,
  BadgeMetrics,
  evaluateBadges,
  isProfileComplete,
  pendingAwards,
} from "./badgeEvaluator.js";

const emptyMetrics = (): BadgeMetrics => ({
  profileComplete: 0,
  raffleEntries: 0,
  rafflesWon: 0,
  eventsAttended: 0,
  connections: 0,
  isPro: 0,
  accountAgeDays: 0,
  forumPosts: null,
});

const earnedIds = (metrics: BadgeMetrics) =>
  evaluateBadges(metrics)
    .filter((item) => item.earned)
    .map((item) => item.badge.id)
    .sort();

test("catálogo: ids únicos y con criterio válido", () => {
  const ids = BADGE_CATALOG.map((badge) => badge.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const badge of BADGE_CATALOG) {
    assert.ok(badge.criterion.threshold > 0, badge.id);
    assert.ok(badge.icon.length > 0, badge.id);
    assert.ok(/^[a-z0-9_]+$/.test(badge.id), badge.id);
  }
});

test("usuario nuevo no tiene insignias", () => {
  assert.deepEqual(earnedIds(emptyMetrics()), []);
});

test("perfil completo: exige los seis datos", () => {
  const full = {
    name: "Ana",
    lastname: "Pérez",
    phone: "+54 11 5555-5555",
    birthday: "1990-05-10",
    country: "Argentina",
    province: "Buenos Aires",
  };
  assert.equal(isProfileComplete(full), true);
  assert.equal(isProfileComplete({ ...full, phone: "  " }), false);
  assert.equal(isProfileComplete({ ...full, birthday: null }), false);
  assert.equal(isProfileComplete({ ...full, birthday: "no-es-fecha" }), false);
  assert.equal(isProfileComplete({ ...full, province: undefined }), false);
});

test("sorteos: primer sorteo con 1, 10 sorteos recién con 10", () => {
  assert.deepEqual(earnedIds({ ...emptyMetrics(), raffleEntries: 1 }), ["first_raffle"]);
  assert.deepEqual(earnedIds({ ...emptyMetrics(), raffleEntries: 9 }), ["first_raffle"]);
  assert.deepEqual(earnedIds({ ...emptyMetrics(), raffleEntries: 10 }), [
    "first_raffle",
    "ten_raffles",
  ]);
});

test("progreso acotado al umbral", () => {
  const tenRaffles = evaluateBadges({ ...emptyMetrics(), raffleEntries: 4 }).find(
    (item) => item.badge.id === "ten_raffles",
  );
  assert.deepEqual(
    { earned: tenRaffles?.earned, current: tenRaffles?.current, target: tenRaffles?.target },
    { earned: false, current: 4, target: 10 },
  );
  const capped = evaluateBadges({ ...emptyMetrics(), raffleEntries: 25 }).find(
    (item) => item.badge.id === "ten_raffles",
  );
  assert.equal(capped?.current, 10);
});

test("ganó sorteo, evento, conexión y PRO", () => {
  assert.deepEqual(
    earnedIds({
      ...emptyMetrics(),
      rafflesWon: 1,
      eventsAttended: 1,
      connections: 3,
      isPro: 1,
    }),
    ["event_attendee", "first_connection", "pro_member", "raffle_winner"],
  );
});

test("aniversario: 364 días no, 365 sí", () => {
  const created = new Date("2025-12-08T03:00:00Z");
  assert.equal(accountAgeDays(created, new Date("2026-12-07T03:00:00Z")), 364);
  assert.equal(accountAgeDays(created, new Date("2026-12-08T03:00:00Z")), 365);
  assert.deepEqual(earnedIds({ ...emptyMetrics(), accountAgeDays: 364 }), []);
  assert.deepEqual(earnedIds({ ...emptyMetrics(), accountAgeDays: 365 }), ["anniversary_1y"]);
  assert.equal(accountAgeDays(null), 0);
});

test("foro: sin datos no otorga ni muestra progreso", () => {
  const forum = evaluateBadges(emptyMetrics()).filter(
    (item) => item.badge.category === "forum",
  );
  assert.equal(forum.length, 4);
  for (const item of forum) {
    assert.equal(item.earned, false);
    assert.equal(item.current, null);
  }
});

test("foro: 100 y 1.000 mensajes dan las insignias por niveles", () => {
  assert.ok(earnedIds({ ...emptyMetrics(), forumPosts: 100 }).includes("forum_100_posts"));
  assert.ok(!earnedIds({ ...emptyMetrics(), forumPosts: 999 }).includes("forum_1000_posts"));
  assert.ok(earnedIds({ ...emptyMetrics(), forumPosts: 1000 }).includes("forum_1000_posts"));
});

test("foro: 1 mensaje da primer post; 10 da conversador", () => {
  assert.deepEqual(earnedIds({ ...emptyMetrics(), forumPosts: 1 }), ["forum_first_post"]);
  assert.deepEqual(earnedIds({ ...emptyMetrics(), forumPosts: 10 }), [
    "forum_10_replies",
    "forum_first_post",
  ]);
});

test("pendingAwards es idempotente: no repite lo ya otorgado", () => {
  const progress = evaluateBadges({ ...emptyMetrics(), raffleEntries: 12, connections: 1 });
  assert.deepEqual(pendingAwards(progress, []).sort(), [
    "first_connection",
    "first_raffle",
    "ten_raffles",
  ]);
  assert.deepEqual(pendingAwards(progress, ["first_raffle", "ten_raffles"]), [
    "first_connection",
  ]);
  assert.deepEqual(
    pendingAwards(progress, ["first_raffle", "ten_raffles", "first_connection"]),
    [],
  );
});

test("insignias ya otorgadas no se pierden si la métrica baja (no se revocan)", () => {
  // Ej.: dejó de ser PRO. pendingAwards solo agrega; nunca devuelve bajas.
  const progress = evaluateBadges({ ...emptyMetrics(), isPro: 0 });
  assert.deepEqual(pendingAwards(progress, ["pro_member"]), []);
});
