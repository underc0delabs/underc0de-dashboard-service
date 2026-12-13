import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCommunityStats, createCommunityStatsCache, fullYearsBetween, type ForumCommunityRaw } from "./communityStats.js";

const raw: ForumCommunityRaw = {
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
  assert.equal(s.foundedAt, "2011-01-05");
  assert.equal(s.years, 15);
  assert.equal(buildCommunityStats(raw, new Date(Date.UTC(2027, 0, 5))).years, 16);
  assert.equal(s.members, 117081);
  assert.equal(s.posts, 107909);
  assert.deepEqual(s.online, { total: 13094, members: 43, guests: 13051 });
});

test("valores basura quedan en 0", () => {
  const s = buildCommunityStats(
    { totalMembers: -3, totalMessages: NaN as any, totalTopics: "x" as any, onlineMembers: null as any, onlineGuests: undefined as any },
    new Date(),
  );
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

test("onlineForum: total del foro (todo smf_log_online en la ventana) sin tocar `online`", () => {
  const s = buildCommunityStats(
    {
      ...raw,
      forumOnline: { total: 15166, members: 120, guests: 13000, spiders: 2046, app: 30, windowMinutes: 4320 },
    },
    new Date(Date.UTC(2026, 11, 12)),
  );
  assert.deepEqual(s.online, { total: 13094, members: 43, guests: 13051 });
  assert.deepEqual(s.onlineForum, { total: 15166, members: 120, guests: 13000, spiders: 2046, app: 30, windowMinutes: 4320 });
});

test("onlineForum: sin dato es null; basura en 0; el total nunca es menor que el desglose", () => {
  assert.equal(buildCommunityStats(raw, new Date()).onlineForum, null);
  const s = buildCommunityStats(
    {
      ...raw,
      forumOnline: { total: 5, members: 10, guests: -1, spiders: "x" as any, app: 99, windowMinutes: NaN as any },
    },
    new Date(),
  );
  assert.deepEqual(s.onlineForum, { total: 10, members: 10, guests: 0, spiders: 0, app: 10, windowMinutes: 0 });
});
