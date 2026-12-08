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
      return !existed;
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
        .map((u) => ({ id: u.id, username: u.username, avatar: u.avatar }));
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
  return { repo, badges, days };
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

  // Con las del foro ya otorgadas no vuelve a consultar el foro.
  await getGamificationActions(repo, own.gateway, () => NOW).getMyBadges(1, "token");
  assert.equal(own.calls.length, 1);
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
  assert.equal(day1.recordedNow, true);
  assert.equal(day1.forumLevel, 3);
  assert.equal(day1.streak.current, 1);

  now = new Date("2026-12-08T02:30:00Z"); // 07/12 23:30 ART: mismo día
  const again = await actions.recordActivity(1, null);
  assert.equal(again.day, "2026-12-07");
  assert.equal(again.recordedNow, false);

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
    "points",
    "position",
    "username",
  ]);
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
