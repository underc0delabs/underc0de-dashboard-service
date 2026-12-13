import { test } from "node:test";
import assert from "node:assert/strict";
import { FriendProfileService, mutualFriends, type FriendProfileDeps } from "./friendProfile.js";

const user = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  username: `u${id}`,
  name: `Nombre${id}`,
  lastname: "Apellido",
  avatar: null,
  status: true,
  is_pro: id === 2,
  createdAt: new Date("2025-01-02T00:00:00Z"),
  birthday: new Date("1990-03-14T03:00:00Z"),
  headline: "Pentester",
  skills: '["web","osint"]',
  password: "hash-que-no-debe-salir",
  email: "secreto@example.com",
  ...extra,
});

const baseDeps = (overrides: Partial<FriendProfileDeps> = {}): FriendProfileDeps => ({
  areFriends: async (a, b) => (a === 1 && b === 2) || (a === 2 && b === 1),
  friendsSince: async () => new Date("2026-11-02T10:00:00Z"),
  findUser: async (id) => (id === 2 ? user(2) : null),
  forumMemberOf: async (id) => (id === 2 ? 177479 : null),
  forumMemberInfo: async () => ({ registeredAt: 1557446400, posts: 321, lastLogin: 1765576800 }),
  forumRecentTopics: async () =>
    Array.from({ length: 8 }, (_, i) => ({ topicId: i + 1, subject: `t${i}`, boardName: "b", lastPostAt: null })),
  listFriends: async (id) => (id === 1 ? [user(2), user(5), user(6)] : [user(1), user(5), user(6), user(7)]),
  level: async () => ({ level: 7, name: "Exploit Dev", xp: 12000, nextLevelXp: 20000 }),
  badges: async () => [{ id: "first_post", name: "Primer post", icon: "x", awardedAt: "2026-01-01T00:00:00.000Z" }],
  ranking: async () => ({ position: 42, total: 1800 }),
  streak: async () => ({ current: 5, max: 12 }),
  log: { warn() {} },
  ...overrides,
});

test("no amigo, inexistente, uno mismo o id inválido: el mismo 404 (sin enumeración)", async () => {
  const service = FriendProfileService(baseDeps());
  for (const [actor, target] of [
    [1, 3],
    [1, 999],
    [1, 1],
    [1, NaN],
    [NaN, 2],
    [1, 1.5],
  ]) {
    await assert.rejects(service.get(actor, target), (e: any) => e.name === "ConnectionNotFoundException");
  }
  // Amigos pero la cuenta ya no está activa: también 404.
  const inactive = FriendProfileService(baseDeps({ findUser: async () => null }));
  await assert.rejects(inactive.get(1, 2), (e: any) => e.name === "ConnectionNotFoundException");
});

test("perfil completo con la forma del contrato, sin año de cumpleaños ni datos privados", async () => {
  const profile = await FriendProfileService(baseDeps()).get(1, 2);
  assert.equal(profile.userId, 2);
  assert.equal(profile.displayName, "Nombre2 Apellido");
  assert.equal(profile.isPro, true);
  assert.equal(profile.forumMemberId, 177479);
  assert.equal(profile.friendsSince, "2026-11-02T10:00:00.000Z");
  assert.equal(profile.memberSince, "2019-05-10T00:00:00.000Z");
  assert.deepEqual(profile.birthday, { day: 14, month: 3 });
  assert.deepEqual(profile.level, { level: 7, title: "Exploit Dev", xp: 12000, nextLevelXp: 20000 });
  assert.deepEqual(profile.badges, [{ key: "first_post", name: "Primer post", icon: "x", earnedAt: "2026-01-01T00:00:00.000Z" }]);
  assert.deepEqual(profile.ranking, { position: 42, total: 1800 });
  assert.deepEqual(profile.streak, { current: 5, best: 12 });
  assert.equal(profile.mutualFriends?.count, 2);
  assert.deepEqual(profile.professional?.skills, ["web", "osint"]);
  assert.equal(profile.forum?.posts, 321);
  assert.equal(profile.forum?.recentTopics.length, 5);
  const json = JSON.stringify(profile);
  assert.ok(!json.includes("hash-que-no-debe-salir"));
  assert.ok(!json.includes("secreto@example.com"));
  assert.ok(!json.includes("1990"));
});

test("cada bloque es null si su fuente falla; el resto sale igual", async () => {
  const boom = async () => {
    throw new Error("caído");
  };
  const profile = await FriendProfileService(
    baseDeps({
      forumMemberOf: boom,
      level: boom,
      badges: boom,
      ranking: boom,
      streak: boom,
      listFriends: boom,
      friendsSince: boom,
    }),
  ).get(1, 2);
  assert.equal(profile.forum, null);
  assert.equal(profile.forumMemberId, null);
  assert.equal(profile.level, null);
  assert.deepEqual(profile.badges, []);
  assert.equal(profile.ranking, null);
  assert.equal(profile.streak, null);
  assert.equal(profile.mutualFriends, null);
  assert.equal(profile.friendsSince, null);
  // Sin foro, la antigüedad es la fecha de alta en la app.
  assert.equal(profile.memberSince, "2025-01-02T00:00:00.000Z");
  assert.equal(profile.username, "u2");

  const forumDown = await FriendProfileService(baseDeps({ forumMemberInfo: boom, forumRecentTopics: boom })).get(1, 2);
  assert.equal(forumDown.forum, null);
  assert.equal(forumDown.forumMemberId, 177479);
});

test("mutualFriends: intersección sin las dos personas, muestra de 3", () => {
  const mine = [user(2), user(5), user(6), user(7), user(8)];
  const theirs = [user(1), user(5), user(6), user(7), user(8)];
  const result = mutualFriends(mine, theirs, 1, 2);
  assert.equal(result.count, 4);
  assert.deepEqual(result.sample.map((s) => s.userId), [5, 6, 7]);
  assert.deepEqual(Object.keys(result.sample[0]).sort(), ["avatar", "displayName", "userId", "username"]);
});
