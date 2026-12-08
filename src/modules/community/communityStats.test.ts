import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCommunityStats, createCommunityStatsCache, fullYearsBetween, type ForumCommunityRaw } from "./communityStats.js";

const raw: ForumCommunityRaw = {
  firstRegisteredAt: Date.UTC(2010, 1, 3, 20, 31) / 1000,
  totalMembers: 117081,
  totalMessages: 107909,
  totalTopics: 31959,
  onlineMembers: 43,
  onlineGuests: 13051,
};

test("años cumplidos: cuenta el aniversario exacto", () => {
  const from = new Date(Date.UTC(2010, 1, 3));
  assert.equal(fullYearsBetween(from, new Date(Date.UTC(2026, 1, 2))), 15);
  assert.equal(fullYearsBetween(from, new Date(Date.UTC(2026, 1, 3))), 16);
  assert.equal(fullYearsBetween(from, new Date(Date.UTC(2026, 11, 8))), 16);
});

test("arma los números y suma conectados sin bots", () => {
  const s = buildCommunityStats(raw, new Date(Date.UTC(2026, 11, 8)));
  assert.equal(s.foundedAt, "2010-02-03");
  assert.equal(s.years, 16);
  assert.equal(s.members, 117081);
  assert.equal(s.posts, 107909);
  assert.deepEqual(s.online, { total: 13094, members: 43, guests: 13051 });
});

test("valores basura quedan en 0", () => {
  const s = buildCommunityStats(
    { firstRegisteredAt: 0, totalMembers: -3, totalMessages: NaN as any, totalTopics: "x" as any, onlineMembers: null as any, onlineGuests: undefined as any },
    new Date(),
  );
  assert.equal(s.years, 0);
  assert.equal(s.members, 0);
  assert.equal(s.posts, 0);
  assert.equal(s.online.total, 0);
});

test("caché: una sola consulta dentro del TTL y pedidos simultáneos comparten la consulta", async () => {
  let calls = 0;
  let t = 0;
  const get = createCommunityStatsCache(async () => (calls++, raw), { ttlMs: 60_000, staleMs: 600_000, now: () => new Date(t) });
  await Promise.all([get(), get(), get()]);
  assert.equal(calls, 1);
  t = 30_000;
  await get();
  assert.equal(calls, 1);
  t = 61_000;
  await get();
  assert.equal(calls, 2);
});

test("caché: si el foro falla sirve el último dato bueno; sin dato, falla", async () => {
  let fail = false;
  let t = 0;
  const get = createCommunityStatsCache(async () => {
    if (fail) throw new Error("foro caído");
    return raw;
  }, { ttlMs: 1_000, staleMs: 10_000, now: () => new Date(t) });
  await get();
  fail = true;
  t = 5_000;
  assert.equal((await get()).members, 117081);
  t = 20_000;
  await assert.rejects(get());

  const empty = createCommunityStatsCache(async () => { throw new Error("x"); }, { ttlMs: 1, staleMs: 1 });
  await assert.rejects(empty());
});
