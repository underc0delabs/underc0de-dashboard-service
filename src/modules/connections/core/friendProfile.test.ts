import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FriendProfileService,
  mutualFriends,
  relationshipFrom,
  type ConnectionRowLite,
  type FriendProfileDeps,
} from "./friendProfile.js";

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
  // 1 y 2 son amigos; 1 y 3 no tienen relación.
  connectionsBetween: async (a, b) =>
    (a === 1 && b === 2) || (a === 2 && b === 1)
      ? [{ id: "c-12", requesterId: 1, addresseeId: 2, status: "accepted" }]
      : [],
  friendsSince: async () => new Date("2026-11-02T10:00:00Z"),
  findUser: async (id) => ([1, 2, 3].includes(id) ? user(id) : null),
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

test("ruta vieja (friendsOnly): no amigo, inexistente, uno mismo o id inválido: el mismo 404 (sin enumeración)", async () => {
  const service = FriendProfileService(baseDeps());
  for (const [actor, target] of [
    [1, 3],
    [1, 999],
    [1, 1],
    [1, NaN],
    [NaN, 2],
    [1, 1.5],
  ]) {
    await assert.rejects(
      service.get(actor, target, { friendsOnly: true }),
      (e: any) => e.name === "ConnectionNotFoundException",
    );
  }
  // Amigos pero la cuenta ya no está activa: también 404.
  const inactive = FriendProfileService(baseDeps({ findUser: async () => null }));
  await assert.rejects(inactive.get(1, 2, { friendsOnly: true }), (e: any) => e.name === "ConnectionNotFoundException");
  // Y entre amigos la ruta vieja sigue andando.
  const ok = await service.get(1, 2, { friendsOnly: true });
  assert.equal(ok.relationship, "friend");
});

test("perfil completo con la forma del contrato, sin año de cumpleaños ni datos privados", async () => {
  const profile = await FriendProfileService(baseDeps()).get(1, 2);
  assert.equal(profile.relationship, "friend");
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

const FRIENDS_ONLY_NULLS = ["badges", "ranking", "forum", "mutualFriends", "streak", "birthday", "friendsSince"] as const;

test("no amigo: solo lo básico; los bloques de amigos en null y sin consultarlos", async () => {
  const called: string[] = [];
  const spy = <T>(name: string, value: T) => async () => {
    called.push(name);
    return value;
  };
  const deps = baseDeps({
    findUser: async (id) => ([1, 3].includes(id) ? user(id) : null),
    forumMemberOf: async (id) => (id === 3 ? 900 : null),
    badges: spy("badges", [{ id: "b", name: "B", icon: "i", awardedAt: "2026-01-01T00:00:00.000Z" }]),
    ranking: spy("ranking", { position: 1, total: 2 }),
    streak: spy("streak", { current: 9, max: 9 }),
    listFriends: spy("listFriends", [user(5)]),
    friendsSince: spy("friendsSince", new Date()),
    forumRecentTopics: spy("forumRecentTopics", [{ topicId: 1, subject: "s", boardName: "b", lastPostAt: null }]),
  });
  const profile = await FriendProfileService(deps).get(1, 3);
  assert.equal(profile.relationship, "none");
  assert.equal(profile.userId, 3);
  assert.equal(profile.username, "u3");
  assert.equal(profile.forumMemberId, 900);
  assert.equal(profile.memberSince, "2019-05-10T00:00:00.000Z");
  assert.deepEqual(profile.level, { level: 7, title: "Exploit Dev", xp: null, nextLevelXp: null });
  assert.deepEqual(profile.professional?.skills, ["web", "osint"]);
  for (const key of FRIENDS_ONLY_NULLS) assert.equal(profile[key], null, key);
  assert.deepEqual(called, []);
  const json = JSON.stringify(profile);
  assert.ok(!json.includes("1990"));
  assert.ok(!json.includes("secreto@example.com"));
  assert.ok(!json.includes("hash-que-no-debe-salir"));
});

test("solicitudes pendientes: request_sent / request_received con su id, y básico igual", async () => {
  const sent = await FriendProfileService(
    baseDeps({ connectionsBetween: async () => [{ id: "out-1", requesterId: 1, addresseeId: 3, status: "pending" }] }),
  ).get(1, 3);
  assert.equal(sent.relationship, "request_sent");
  assert.equal(sent.outgoingRequestId, "out-1");
  assert.equal(sent.incomingRequestId, null);
  for (const key of FRIENDS_ONLY_NULLS) assert.equal(sent[key], null, key);

  const received = await FriendProfileService(
    baseDeps({ connectionsBetween: async () => [{ id: "in-1", requesterId: 3, addresseeId: 1, status: "pending" }] }),
  ).get(1, 3);
  assert.equal(received.relationship, "request_received");
  assert.equal(received.incomingRequestId, "in-1");
  assert.equal(received.outgoingRequestId, null);
  for (const key of FRIENDS_ONLY_NULLS) assert.equal(received[key], null, key);
});

test("bloqueo en cualquier sentido, destino inactivo/inexistente o quien llama inactivo: el mismo 404", async () => {
  const isNotFound = (e: any) => e.name === "ConnectionNotFoundException";
  for (const rows of [
    [{ id: "b1", requesterId: 1, addresseeId: 3, status: "blocked" }],
    [{ id: "b2", requesterId: 3, addresseeId: 1, status: "blocked" }],
    // Bloqueo aunque haya otra fila aceptada.
    [
      { id: "a", requesterId: 1, addresseeId: 3, status: "accepted" },
      { id: "b3", requesterId: 3, addresseeId: 1, status: "blocked" },
    ],
  ] as ConnectionRowLite[][]) {
    await assert.rejects(FriendProfileService(baseDeps({ connectionsBetween: async () => rows })).get(1, 3), isNotFound);
  }
  const service = FriendProfileService(baseDeps());
  for (const [actor, target] of [
    [1, 999],
    [1, NaN],
    [1, 0],
    [1, -3],
    [1, 1.5],
    [NaN, 3],
    [1, 2 ** 31],
  ]) {
    await assert.rejects(service.get(actor, target), isNotFound);
  }
  const inactiveTarget = FriendProfileService(
    baseDeps({ findUser: async (id) => (id === 3 ? user(3, { status: false }) : user(id)) }),
  );
  await assert.rejects(inactiveTarget.get(1, 3), isNotFound);
  const inactiveActor = FriendProfileService(baseDeps({ findUser: async (id) => (id === 3 ? user(3) : null) }));
  await assert.rejects(inactiveActor.get(1, 3), isNotFound);
});

test("uno mismo: perfil completo con relationship self, sin amigos en común ni 'amigos desde'", async () => {
  const profile = await FriendProfileService(
    baseDeps({ forumMemberOf: async () => 177479 }),
  ).get(1, 1);
  assert.equal(profile.relationship, "self");
  assert.deepEqual(profile.streak, { current: 5, best: 12 });
  assert.equal(profile.badges?.length, 1);
  assert.equal(profile.mutualFriends, null);
  assert.equal(profile.friendsSince, null);
  assert.ok(profile.forum);
});

test("relationshipFrom: prioridad bloqueo > amistad > recibida > enviada; ignora filas de terceros", () => {
  const r = (id: string, from: number, to: number, status: string) => ({ id, requesterId: from, addresseeId: to, status });
  assert.equal(relationshipFrom([], 1, 3).relationship, "none");
  assert.equal(relationshipFrom([r("x", 1, 3, "rejected")], 1, 3).relationship, "none");
  assert.equal(relationshipFrom([r("x", 5, 3, "accepted")], 1, 3).relationship, "none");
  assert.equal(relationshipFrom([r("x", 3, 1, "accepted"), r("y", 1, 3, "pending")], 1, 3).relationship, "friend");
  assert.deepEqual(relationshipFrom([r("x", 1, 3, "pending"), r("y", 3, 1, "pending")], 1, 3), {
    relationship: "request_received",
    incomingRequestId: "y",
    outgoingRequestId: null,
  });
});
