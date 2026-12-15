import assert from "node:assert/strict";
import test from "node:test";
import type {
  BadgeCounts,
  GamificationUserRow,
  IGamificationRepository,
  MonthlyRawData,
} from "../../infrastructure/repository/GamificationRepository.js";
import type { IForumActivityGateway } from "../../infrastructure/gateways/forumActivityGateway.js";
import { getGamificationActions } from "./gamificationActionsProvider.js";
import { LEADERBOARD_POINTS } from "../domain/leaderboardPoints.js";

const NOW = new Date("2026-12-08T15:00:00Z"); // 12:00 ART

const makeUser = (id: number, extra: Partial<GamificationUserRow> = {}): GamificationUserRow => ({
  id,
  username: `user${id}`,
  email: `user${id}@mail.com`,
  name: null,
  lastname: null,
  phone: null,
  birthday: null,
  country: null,
  province: null,
  avatar: null,
  is_pro: false,
  status: true,
  createdAt: "2026-11-01T00:00:00Z",
  ...extra,
});

const makeRepo = (
  users: GamificationUserRow[],
  counts: Partial<BadgeCounts> = {},
  monthly: Partial<MonthlyRawData> = {},
) => {
  const badges = new Map<number, Map<string, Date>>();
  const days = new Map<number, Map<string, number | null>>();
  const floors = new Map<number, number>();
  const repo: IGamificationRepository = {
    async findUser(id) {
      return users.find((u) => u.id === id) ?? null;
    },
    async listActiveUserIds(afterId, limit) {
      return users.filter((u) => u.status && u.id > afterId).map((u) => u.id).slice(0, limit);
    },
    async getBadgeCounts() {
      return {
        raffleEntries: 0,
        rafflesWon: 0,
        eventsAttended: 0,
        connections: 0,
        activePlans: 0,
        ...counts,
      };
    },
    async listUserBadges(userId) {
      return Array.from(badges.get(userId)?.entries() ?? []).map(([badgeId, awardedAt]) => ({
        badgeId,
        awardedAt,
      }));
    },
    async awardBadge(userId, badgeId, awardedAt) {
      const map = badges.get(userId) ?? new Map();
      if (map.has(badgeId)) return false;
      map.set(badgeId, awardedAt);
      badges.set(userId, map);
      return true;
    },
    async recordActivityDay(userId, day, forumLevel) {
      const map = days.get(userId) ?? new Map();
      const existed = map.has(day);
      if (!existed || forumLevel != null) map.set(day, forumLevel ?? map.get(day) ?? null);
      days.set(userId, map);
    },
    async listActivityDays(userId) {
      return Array.from(days.get(userId)?.keys() ?? []).sort();
    },
    async getMonthlyRawData() {
      return {
        raffleEntries: new Map(),
        connections: new Map(),
        eventCheckins: new Map(),
        badges: new Map(),
        activeDays: new Map(),
        ...monthly,
      };
    },
    async findActiveUsersByIds(ids) {
      return users
        .filter((u) => u.status && ids.includes(u.id))
        .map((u) => ({ id: u.id, username: u.username, email: u.email, avatar: u.avatar }));
    },
    async findUsersByForumIdentity(names, emails) {
      return users
        .filter((u) => u.status && (names.map((n) => n.toLowerCase()).includes(u.username.toLowerCase()) || emails.map((e) => e.toLowerCase()).includes(u.email.toLowerCase())))
        .map((u) => ({ id: u.id, username: u.username, email: u.email }));
    },
    async levelFloors(ids) {
      return new Map([...floors].filter(([id]) => ids.includes(id)));
    },
    async latestForumLevels(ids) {
      const map = new Map<number, number>();
      for (const id of ids) {
        const levels = Array.from(days.get(id)?.entries() ?? [])
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([, level]) => level)
          .filter((level): level is number => level != null);
        if (levels.length) map.set(id, levels[levels.length - 1]);
      }
      return map;
    },
  };
  return { repo, badges, days, floors };
};

const makeForum = (
  identity: { email: string | null; memberName: string | null } | null,
  snapshot = { totalPosts: 12 as number | null, level: 3 as number | null },
) => {
  const calls: Array<{ includeTotal: boolean; includeLevel: boolean }> = [];
  const gateway: IForumActivityGateway = {
    readIdentity: () => identity,
    async fetchSnapshot(_token, options) {
      calls.push(options);
      return {
        totalPosts: options.includeTotal ? snapshot.totalPosts : null,
        level: options.includeLevel ? snapshot.level : null,
      };
    },
  };
  return { gateway, calls };
};

test("getMyBadges otorga una sola vez (idempotente) y reporta newlyAwarded", async () => {
  const { repo } = makeRepo([makeUser(1)], { raffleEntries: 2, connections: 1 });
  const actions = getGamificationActions(repo, makeForum(null).gateway, () => NOW);

  const first = await actions.getMyBadges(1, null);
  assert.deepEqual(first.newlyAwarded.sort(), ["first_connection", "first_raffle"]);
  const second = await actions.getMyBadges(1, null);
  assert.deepEqual(second.newlyAwarded, []);
  const raffle = second.badges.find((b) => b.id === "first_raffle");
  assert.equal(raffle?.awarded, true);
  const ten = second.badges.find((b) => b.id === "ten_raffles");
  assert.deepEqual(ten?.progress, { current: 2, target: 10 });
  assert.equal(second.forumDataAvailable, false);
});

test("getMyBadges usa el foro solo si el token es del mismo usuario", async () => {
  const { repo } = makeRepo([makeUser(1)]);
  const foreign = makeForum({ email: "otro@mail.com", memberName: "otro" });
  const result = await getGamificationActions(repo, foreign.gateway, () => NOW).getMyBadges(
    1,
    "token",
  );
  assert.equal(foreign.calls.length, 0);
  assert.ok(!result.newlyAwarded.includes("forum_first_post"));

  const own = makeForum({ email: null, memberName: "USER1" });
  const ownResult = await getGamificationActions(repo, own.gateway, () => NOW).getMyBadges(
    1,
    "token",
  );
  assert.deepEqual(own.calls, [{ includeTotal: true, includeLevel: false }]);
  assert.deepEqual(ownResult.newlyAwarded.sort(), ["forum_10_replies", "forum_first_post"]);
  assert.equal(ownResult.forumDataAvailable, true);

  // Mientras quede alguna del foro sin otorgar (100 y 1.000 mensajes) se sigue
  // consultando para mostrar el progreso.
  await getGamificationActions(repo, own.gateway, () => NOW).getMyBadges(1, "token");
  assert.equal(own.calls.length, 2);
});

test("getMyBadges rechaza usuarios inactivos", async () => {
  const { repo } = makeRepo([makeUser(1, { status: false })]);
  await assert.rejects(
    getGamificationActions(repo, makeForum(null).gateway, () => NOW).getMyBadges(1),
    { name: "UserNotActiveException" },
  );
});

test("recordActivity registra un día por fecha ART y calcula la racha", async () => {
  const { repo } = makeRepo([makeUser(1, { email: "a@a.com", username: "ana" })]);
  const forum = makeForum({ email: "a@a.com", memberName: null });
  let now = new Date("2026-12-07T12:00:00Z");
  const actions = getGamificationActions(repo, forum.gateway, () => now);

  const day1 = await actions.recordActivity(1, "token");
  assert.equal(day1.day, "2026-12-07");
  assert.equal(day1.forumLevel, 3);
  assert.equal(day1.streak.current, 1);

  now = new Date("2026-12-08T02:30:00Z"); // 07/12 23:30 ART: mismo día
  const again = await actions.recordActivity(1, null);
  assert.equal(again.day, "2026-12-07");
  assert.equal(again.streak.current, 1);

  now = new Date("2026-12-08T03:05:00Z"); // 08/12 00:05 ART: día nuevo
  const day2 = await actions.recordActivity(1, null);
  assert.equal(day2.day, "2026-12-08");
  assert.equal(day2.streak.current, 2);
  assert.equal(day2.streak.max, 2);
});

test("getLeaderboard: top 50, posición propia y sin datos privados", async () => {
  const users = Array.from({ length: 60 }, (_, i) =>
    makeUser(i + 1, { email: `secret${i}@mail.com`, phone: "123" }),
  );
  const raffleEntries = new Map(users.map((u) => [u.id, u.id])); // user N → N participaciones
  const { repo } = makeRepo(users, {}, { raffleEntries });
  const actions = getGamificationActions(repo, makeForum(null).gateway, () => NOW);

  const board = await actions.getLeaderboard("2026-12", 3);
  assert.equal(board.month, "2026-12");
  assert.equal(board.entries.length, 50);
  assert.equal(board.totalParticipants, 60);
  assert.equal(board.entries[0].username, "user60");
  assert.equal(board.entries[0].points, 60 * LEADERBOARD_POINTS.raffleEntry);
  assert.equal(board.me?.position, 58);
  assert.equal(board.me?.points, 3 * LEADERBOARD_POINTS.raffleEntry);
  assert.deepEqual(Object.keys(board.entries[0]).sort(), [
    "avatarUrl",
    "isSelf",
    "level",
    "levelKey",
    "levelName",
    "points",
    "position",
    "userId",
    "username",
  ]);
  assert.equal(board.entries[0].userId, 60);
  assert.ok(!JSON.stringify(board).includes("secret"));
});

test("getLeaderboard: sin sesión no hay 'me'; mes inválido o futuro falla", async () => {
  const { repo } = makeRepo([makeUser(1)]);
  const actions = getGamificationActions(repo, makeForum(null).gateway, () => NOW);
  const board = await actions.getLeaderboard(undefined, null);
  assert.equal(board.month, "2026-12");
  assert.equal(board.me, null);
  await assert.rejects(actions.getLeaderboard("2026-13", null), { code: "UC-GAM-001" });
  await assert.rejects(actions.getLeaderboard("2027-01", null), { code: "UC-GAM-001" });
});

test("getPublicBadges devuelve solo insignias otorgadas", async () => {
  const { repo } = makeRepo([makeUser(1)], { rafflesWon: 1 });
  const actions = getGamificationActions(repo, makeForum(null).gateway, () => NOW);
  assert.deepEqual(await actions.getPublicBadges(1), []);
  await actions.evaluateBadgesForUser(1);
  const list = await actions.getPublicBadges(1);
  assert.deepEqual(
    list.map((b) => b.id),
    ["raffle_winner"],
  );
  assert.deepEqual(Object.keys(list[0]).sort(), ["awardedAt", "description", "icon", "id", "name"]);
});


test("foro: suma en el ranking (con prioridad) y en el nivel; si el foro falla, sigue sin él", async () => {
  const users = [makeUser(1), makeUser(2)];
  const { repo } = makeRepo(users, {}, { raffleEntries: new Map([[1, 3]]) });
  const forumDb = {
    isAvailable: () => true,
    async monthlyActivity() {
      return [{ memberId: 77, memberName: users[1].username.toUpperCase(), email: "otro@x", days: [{ day: "2026-12-02", topics: 1, messages: 2 }] }];
    },
    async lifetimeFor(list: { id: number }[]) {
      return new Map(list.filter((u) => u.id === 2).map((u) => [u.id, { posts: 20, topics: 5 }]));
    },
  };
  const actions = getGamificationActions(repo, makeForum(null).gateway, () => NOW, forumDb);
  const board = await actions.getLeaderboard("2026-12", 2);
  assert.equal(board.entries[0].username, users[1].username);
  assert.equal(board.entries[0].points, 40 + 30);
  assert.equal(board.me?.breakdown.forum, 70);
  const level = await actions.getMyLevel(2);
  assert.equal(level.breakdown.forum, 5 * 40 + 15 * 30);
  assert.equal(level.forumDataAvailable, true);
  assert.equal(level.xp, 650);
  assert.equal(level.level, 2); // umbrales nuevos: Aprendiz pide 700

  const broken = getGamificationActions(repo, makeForum(null).gateway, () => NOW, {
    isAvailable: () => true,
    monthlyActivity: async () => { throw new Error("túnel caído"); },
    lifetimeFor: async () => { throw new Error("túnel caído"); },
  });
  const fallback = await broken.getLeaderboard("2026-12", 1);
  assert.equal(fallback.entries[0].points, 3 * LEADERBOARD_POINTS.raffleEntry);
  const noForum = await broken.getMyLevel(2);
  assert.equal(noForum.forumDataAvailable, false);
  assert.equal(noForum.breakdown.forum, 0);
});

test("nivel: quien ya había llegado a un nivel con los umbrales viejos no baja", async () => {
  const users = [makeUser(1), makeUser(2)];
  const { repo, floors } = makeRepo(users, {}, { raffleEntries: new Map([[1, 60], [2, 60]]) });
  floors.set(1, 3); // 600 XP: Aprendiz con la tabla vieja, Newbie con la nueva
  const actions = getGamificationActions(repo, makeForum(null).gateway, () => NOW);
  const kept = await actions.getMyLevel(1);
  assert.equal(kept.xp, 600);
  assert.equal(kept.level, 3);
  assert.equal(kept.progress, 0);
  assert.equal(kept.nextLevelXp, 1_800);
  const fresh = await actions.getMyLevel(2);
  assert.equal(fresh.level, 2);

  // Si la tabla de pisos falla, el nivel se calcula igual (sin piso).
  const failing = { ...repo, levelFloors: async () => { throw new Error("sin tabla"); } };
  const fallback = await getGamificationActions(failing, makeForum(null).gateway, () => NOW).getMyLevel(1);
  assert.equal(fallback.level, 2);
});
