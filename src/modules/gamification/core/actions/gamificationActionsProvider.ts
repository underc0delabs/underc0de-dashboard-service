import { getFileUrl } from "../../../../helpers/file-url.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { UserNotActiveException } from "../../../users/core/exceptions/UserNotActiveException.js";
import { UserNotExistException } from "../../../users/core/exceptions/UserNotExistException.js";
import type {
  GamificationUserRow,
  IGamificationRepository,
  UserBadgeRow,
} from "../../infrastructure/repository/GamificationRepository.js";
import type {
  ForumActivitySnapshot,
  IForumActivityGateway,
} from "../../infrastructure/gateways/forumActivityGateway.js";
import { BADGE_CATALOG, BadgeCategory, findBadge } from "../domain/badgeCatalog.js";
import {
  accountAgeDays,
  BadgeMetrics,
  evaluateBadges,
  isProfileComplete,
  pendingAwards,
} from "../domain/badgeEvaluator.js";
import { parseMonth, toArgentinaDay, toArgentinaMonth } from "../domain/argentinaDay.js";
import { computeStreaks, StreakSummary } from "../domain/streaks.js";
import {
  computeMonthlyPoints,
  LEADERBOARD_POINTS,
  LEADERBOARD_TOP_SIZE,
  PointsBreakdown,
  rankUsers,
  RankedUser,
} from "../domain/leaderboardPoints.js";
import { computeLifetimeXp, LevelInfo, levelFromXp, XpBreakdown } from "../domain/xpLevels.js";
import {
  AppUserIdentity,
  ForumLifetime,
  IForumDbGateway,
  matchUsersToMembers,
} from "../../infrastructure/gateways/forumDbGateway.js";

export interface BadgeView {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: BadgeCategory;
  awarded: boolean;
  awardedAt: string | null;
  /** null en las del foro cuando no hay datos del foro. */
  progress: { current: number | null; target: number };
}

export interface MyBadgesResult {
  badges: BadgeView[];
  /** Insignias otorgadas en ESTE pedido (para la celebración en la app). */
  newlyAwarded: string[];
  streak: StreakSummary;
  forumDataAvailable: boolean;
}

export interface PublicBadge {
  id: string;
  name: string;
  description: string;
  icon: string;
  awardedAt: string;
}

export interface ActivityResult {
  day: string;
  streak: StreakSummary;
  forumLevel: number | null;
  /** Nivel único (XP). null si no se pudo calcular. */
  level: LevelInfo | null;
}

export interface MyLevelResult extends LevelInfo {
  breakdown: XpBreakdown;
  /** false si la base del foro no respondió (el XP del foro no está incluido). */
  forumDataAvailable: boolean;
}

export interface LeaderboardEntry {
  position: number;
  /** Id de Users: la app abre el perfil (GET /connections/users/:userId/profile). */
  userId: number;
  username: string;
  avatarUrl: string | null;
  level: number | null;
  levelKey: string | null;
  levelName: string | null;
  points: number;
  isSelf: boolean;
}

export interface LeaderboardResult {
  month: string;
  generatedAt: string;
  pointsTable: typeof LEADERBOARD_POINTS;
  totalParticipants: number;
  entries: LeaderboardEntry[];
  me: {
    position: number | null;
    points: number;
    level: number | null;
    levelKey: string | null;
    levelName: string | null;
    breakdown: PointsBreakdown;
  } | null;
}

export interface IGamificationActions {
  getMyBadges(userId: number, forumToken?: string | null): Promise<MyBadgesResult>;
  getPublicBadges(userId: number): Promise<PublicBadge[]>;
  recordActivity(userId: number, forumToken?: string | null): Promise<ActivityResult>;
  getMyLevel(userId: number): Promise<MyLevelResult>;
  getLeaderboard(month: string | undefined, viewerId: number | null): Promise<LeaderboardResult>;
  /** Evalúa y guarda insignias sin datos del foro (job periódico). */
  evaluateBadgesForUser(userId: number): Promise<string[]>;
  /** Posición en el ranking del mes actual (el de /leaderboard). null si no suma puntos este mes. */
  getRankPosition(userId: number): Promise<{ position: number; total: number } | null>;
  /** Racha actual y máxima de un usuario activo. */
  getStreak(userId: number): Promise<StreakSummary>;
}

const sameText = (a: unknown, b: unknown) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.trim() !== "" &&
  a.trim().toLowerCase() === b.trim().toLowerCase();

type RankedWithAvatar = RankedUser & { avatar: string | null; email: string };

interface CachedRanking {
  expiresAt: number;
  ranked: RankedWithAvatar[];
  breakdowns: Map<number, PointsBreakdown>;
}

const RANKING_CACHE_TTL_MS = 60_000;
const LIFETIME_CACHE_TTL_MS = 10 * 60_000;
const ALL_TIME_RANGE = () => ({
  start: new Date(0),
  end: new Date(Date.now() + 24 * 60 * 60 * 1000),
  firstDay: "1970-01-01",
  nextMonthFirstDay: "9999-12-31",
});

export const getGamificationActions = (
  repository: IGamificationRepository,
  forumGateway: IForumActivityGateway,
  now: () => Date = () => new Date(),
  forumDb: IForumDbGateway | null = null,
): IGamificationActions => {
  const rankingCache = new Map<string, CachedRanking>();
  let lifetimeAppCache: { at: number; promise: ReturnType<IGamificationRepository["getMonthlyRawData"]> } | null = null;
  const forumLifetimeCache = new Map<number, { at: number; value: ForumLifetime | null }>();

  const forumDbOn = () => Boolean(forumDb?.isAvailable());

  /** Totales históricos de la app para todos los usuarios (una consulta agrupada, cacheada). */
  const lifetimeApp = () => {
    if (!lifetimeAppCache || Date.now() - lifetimeAppCache.at > LIFETIME_CACHE_TTL_MS) {
      const promise = repository.getMonthlyRawData(ALL_TIME_RANGE());
      lifetimeAppCache = { at: Date.now(), promise };
      promise.catch(() => {
        if (lifetimeAppCache?.promise === promise) lifetimeAppCache = null;
      });
    }
    return lifetimeAppCache.promise;
  };

  /**
   * Totales históricos del foro de cada usuario (cacheados). Devuelve null si la base
   * del foro no está disponible: el XP sale sin el foro y se avisa con forumDataAvailable.
   */
  const forumLifetime = async (users: AppUserIdentity[]): Promise<Map<number, ForumLifetime | null> | null> => {
    if (!forumDbOn() || users.length === 0) return forumDbOn() ? new Map() : null;
    const out = new Map<number, ForumLifetime | null>();
    const missing: AppUserIdentity[] = [];
    for (const u of users) {
      const hit = forumLifetimeCache.get(u.id);
      if (hit && Date.now() - hit.at < LIFETIME_CACHE_TTL_MS) out.set(u.id, hit.value);
      else missing.push(u);
    }
    if (missing.length) {
      try {
        const found = await forumDb!.lifetimeFor(missing);
        for (const u of missing) {
          const value = found.get(u.id) ?? null;
          forumLifetimeCache.set(u.id, { at: Date.now(), value });
          out.set(u.id, value);
        }
        if (forumLifetimeCache.size > 20_000) forumLifetimeCache.clear();
      } catch (error) {
        console.warn("[GAMIFICATION] Foro no disponible para el XP:", error instanceof Error ? error.message : error);
        return null;
      }
    }
    return out;
  };

  const levelsFor = async (
    users: AppUserIdentity[],
  ): Promise<{ levels: Map<number, { info: LevelInfo; breakdown: XpBreakdown }>; forumOk: boolean }> => {
    const [app, forum, floors] = await Promise.all([
      lifetimeApp(),
      forumLifetime(users),
      // Si la tabla no está (o falla), se calcula sin piso: nunca rompe el nivel.
      repository.levelFloors(users.map((u) => u.id)).catch((error) => {
        console.warn("[GAMIFICATION] Sin pisos de nivel:", error instanceof Error ? error.message : error);
        return new Map<number, number>();
      }),
    ]);
    const levels = new Map<number, { info: LevelInfo; breakdown: XpBreakdown }>();
    for (const u of users) {
      const f = forum?.get(u.id) ?? null;
      const breakdown = computeLifetimeXp({
        forumPosts: f?.posts ?? 0,
        forumTopics: f?.topics ?? 0,
        raffleEntries: app.raffleEntries.get(u.id) ?? 0,
        connections: app.connections.get(u.id) ?? 0,
        eventCheckins: app.eventCheckins.get(u.id) ?? 0,
        badges: app.badges.get(u.id) ?? 0,
        activeDays: app.activeDays.get(u.id)?.length ?? 0,
        challengesSolved: app.challengesSolved?.get(u.id) ?? 0,
        challengeHintXp: app.challengeHintXp?.get(u.id) ?? 0,
      });
      levels.set(u.id, { info: levelFromXp(breakdown.total, floors.get(u.id)), breakdown });
    }
    return { levels, forumOk: forum != null };
  };

  /** Mensajes históricos del foro de un usuario leídos de la base (null si no hay datos). */
  const forumPostsFromDb = async (user: GamificationUserRow): Promise<number | null> => {
    const map = await forumLifetime([{ id: user.id, username: user.username, email: user.email }]);
    if (!map) return null;
    return map.get(user.id)?.posts ?? 0;
  };

  /** Actividad del foro del mes por usuario de la app. Si el foro falla, el ranking sigue sin él. */
  const monthlyForumByUser = async (range: { start: Date; end: Date }) => {
    const byUser = new Map<number, { day: string; topics: number; messages: number }[]>();
    if (!forumDbOn()) return byUser;
    try {
      const members = await forumDb!.monthlyActivity(range);
      if (members.length === 0) return byUser;
      const users = await repository.findUsersByForumIdentity(
        members.map((m) => m.memberName),
        members.map((m) => m.email),
      );
      for (const [userId, member] of matchUsersToMembers(users, members)) {
        byUser.set(userId, member.days);
      }
    } catch (error) {
      console.warn("[GAMIFICATION] Ranking sin datos del foro:", error instanceof Error ? error.message : error);
    }
    return byUser;
  };

  const requireActiveUser = async (userId: number): Promise<GamificationUserRow> => {
    if (!Number.isFinite(userId) || userId <= 0) throw new UserNotExistException();
    const user = await repository.findUser(userId);
    if (!user) throw new UserNotExistException();
    if (user.status === false) throw new UserNotActiveException();
    return user;
  };

  /**
   * Consulta el foro solo si el token del foro es del mismo usuario (por
   * username o email) y solo lo que haga falta. Cualquier error → sin datos.
   */
  const readForum = async (
    user: GamificationUserRow,
    forumToken: string | null | undefined,
    options: { includeTotal: boolean; includeLevel: boolean },
  ): Promise<ForumActivitySnapshot | null> => {
    const token = forumToken?.trim();
    if (!token || (!options.includeTotal && !options.includeLevel)) return null;
    const identity = forumGateway.readIdentity(token);
    if (!identity) return null;
    const owns =
      sameText(identity.memberName, user.username) || sameText(identity.email, user.email);
    if (!owns) return null;
    try {
      return await forumGateway.fetchSnapshot(token, options);
    } catch {
      return null;
    }
  };

  const buildMetrics = async (
    user: GamificationUserRow,
    forumPosts: number | null,
  ): Promise<BadgeMetrics> => {
    const counts = await repository.getBadgeCounts(user.id, user.email);
    return {
      profileComplete: isProfileComplete(user) ? 1 : 0,
      raffleEntries: counts.raffleEntries,
      rafflesWon: counts.rafflesWon,
      eventsAttended: counts.eventsAttended,
      connections: counts.connections,
      isPro: user.is_pro || counts.activePlans > 0 ? 1 : 0,
      accountAgeDays: accountAgeDays(user.createdAt, now()),
      forumPosts,
    };
  };

  /** Evalúa y otorga lo que falte. Devuelve los ids insertados en esta llamada. */
  const evaluateAndAward = async (
    user: GamificationUserRow,
    forumPosts: number | null,
    ownedRows?: UserBadgeRow[],
  ) => {
    const [metrics, owned] = await Promise.all([
      buildMetrics(user, forumPosts),
      ownedRows ? Promise.resolve(ownedRows) : repository.listUserBadges(user.id),
    ]);
    const progress = evaluateBadges(metrics);
    const toAward = pendingAwards(
      progress,
      owned.map((row) => row.badgeId),
    );
    const awardedAt = now();
    const newlyAwarded: string[] = [];
    for (const badgeId of toAward) {
      if (await repository.awardBadge(user.id, badgeId, awardedAt)) {
        newlyAwarded.push(badgeId);
      }
    }
    return { progress, owned, newlyAwarded, awardedAt };
  };

  const computeRanking = async (monthKey: string): Promise<CachedRanking> => {
    const cached = rankingCache.get(monthKey);
    if (cached && cached.expiresAt > Date.now()) return cached;

    const range = parseMonth(monthKey)!;
    const [raw, forumByUser] = await Promise.all([
      repository.getMonthlyRawData(range),
      monthlyForumByUser(range),
    ]);
    const candidateIds = new Set<number>([
      ...forumByUser.keys(),
      ...raw.raffleEntries.keys(),
      ...raw.connections.keys(),
      ...raw.eventCheckins.keys(),
      ...raw.badges.keys(),
      ...raw.activeDays.keys(),
      ...(raw.challengesSolved?.keys() ?? []),
    ]);
    const users = await repository.findActiveUsersByIds(Array.from(candidateIds));
    const breakdowns = new Map<number, PointsBreakdown>();
    const scored = users.map((user) => {
      const breakdown = computeMonthlyPoints({
        raffleEntries: raw.raffleEntries.get(user.id) ?? 0,
        connections: raw.connections.get(user.id) ?? 0,
        eventCheckins: raw.eventCheckins.get(user.id) ?? 0,
        badges: raw.badges.get(user.id) ?? 0,
        activeDays: raw.activeDays.get(user.id) ?? [],
        forumDays: forumByUser.get(user.id) ?? [],
        challengesSolved: raw.challengesSolved?.get(user.id) ?? 0,
        challengeHintXp: raw.challengeHintXp?.get(user.id) ?? 0,
      });
      breakdowns.set(user.id, breakdown);
      return {
        userId: user.id,
        username: user.username,
        points: breakdown.total,
        forumPoints: breakdown.forum,
      };
    });
    const avatars = new Map(users.map((user) => [user.id, user.avatar]));
    const emails = new Map(users.map((user) => [user.id, user.email]));
    const ranked: RankedWithAvatar[] = rankUsers(scored).map((entry) => ({
      ...entry,
      avatar: avatars.get(entry.userId) ?? null,
      email: emails.get(entry.userId) ?? "",
    }));
    const result: CachedRanking = {
      expiresAt: Date.now() + RANKING_CACHE_TTL_MS,
      ranked,
      breakdowns,
    };
    rankingCache.set(monthKey, result);
    if (rankingCache.size > 24) {
      const oldest = rankingCache.keys().next().value;
      if (oldest) rankingCache.delete(oldest);
    }
    return result;
  };

  return {
    async getMyBadges(userId, forumToken) {
      const user = await requireActiveUser(userId);
      const ownedBefore = await repository.listUserBadges(user.id);
      const ownedIds = new Set(ownedBefore.map((row) => row.badgeId));
      const forumBadgesPending = BADGE_CATALOG.some(
        (badge) => badge.category === "forum" && !ownedIds.has(badge.id),
      );
      const forum = await readForum(user, forumToken, {
        includeTotal: forumBadgesPending,
        includeLevel: false,
      });
      let forumPosts = forum?.totalPosts ?? null;
      if (forumPosts == null && forumBadgesPending) {
        forumPosts = await forumPostsFromDb(user);
      }

      const { progress, owned, newlyAwarded, awardedAt } = await evaluateAndAward(
        user,
        forumPosts,
        ownedBefore,
      );
      const awardedMap = new Map(owned.map((row) => [row.badgeId, row.awardedAt]));
      for (const id of newlyAwarded) awardedMap.set(id, awardedAt);

      const badges: BadgeView[] = progress.map(({ badge, current, target }) => {
        const awardedDate = awardedMap.get(badge.id) ?? null;
        return {
          id: badge.id,
          name: badge.name,
          description: badge.description,
          icon: badge.icon,
          category: badge.category,
          awarded: awardedDate != null,
          awardedAt: awardedDate ? awardedDate.toISOString() : null,
          progress: {
            current: awardedDate != null ? target : current,
            target,
          },
        };
      });

      const days = await repository.listActivityDays(user.id);
      return {
        badges,
        newlyAwarded,
        streak: computeStreaks(days, toArgentinaDay(now())),
        forumDataAvailable: forumPosts != null || !forumBadgesPending,
      };
    },

    async getPublicBadges(userId) {
      const user = await requireActiveUser(userId);
      const rows = await repository.listUserBadges(user.id);
      return rows
        .map((row) => {
          const badge = findBadge(row.badgeId);
          if (!badge) return null;
          return {
            id: badge.id,
            name: badge.name,
            description: badge.description,
            icon: badge.icon,
            awardedAt: row.awardedAt.toISOString(),
          };
        })
        .filter((item): item is PublicBadge => item != null);
    },

    async recordActivity(userId, forumToken) {
      const user = await requireActiveUser(userId);
      const day = toArgentinaDay(now());
      const forum = await readForum(user, forumToken, {
        includeTotal: false,
        includeLevel: true,
      });
      const forumLevel = forum?.level ?? null;
      await repository.recordActivityDay(user.id, day, forumLevel);
      const days = await repository.listActivityDays(user.id);
      let level: LevelInfo | null = null;
      try {
        const { levels } = await levelsFor([{ id: user.id, username: user.username, email: user.email }]);
        level = levels.get(user.id)?.info ?? null;
      } catch (error) {
        console.warn("[GAMIFICATION] No se pudo calcular el nivel:", error instanceof Error ? error.message : error);
      }
      return {
        day,
        streak: computeStreaks(days, day),
        forumLevel,
        level,
      };
    },

    async getMyLevel(userId) {
      const user = await requireActiveUser(userId);
      const { levels, forumOk } = await levelsFor([
        { id: user.id, username: user.username, email: user.email },
      ]);
      const entry = levels.get(user.id)!;
      return { ...entry.info, breakdown: entry.breakdown, forumDataAvailable: forumOk };
    },

    async getLeaderboard(month, viewerId) {
      const monthKey = month?.trim() ? month.trim() : toArgentinaMonth(now());
      const range = parseMonth(monthKey);
      if (!range || range.month > toArgentinaMonth(now())) {
        throw new CodedError(
          ERROR_CODES.GAM_INVALID_MONTH,
          "Mes inválido. Usá el formato YYYY-MM (hasta el mes actual).",
          400,
          "InvalidMonthException",
        );
      }

      const { ranked, breakdowns } = await computeRanking(range.month);
      const top = ranked.slice(0, LEADERBOARD_TOP_SIZE);
      const selfEntry = viewerId ? ranked.find((entry) => entry.userId === viewerId) : undefined;
      const levelUsers: AppUserIdentity[] = top.map((entry) => ({
        id: entry.userId,
        username: entry.username,
        email: entry.email,
      }));
      if (viewerId && !levelUsers.some((u) => u.id === viewerId)) {
        const viewer = selfEntry
          ? { id: viewerId, username: selfEntry.username, email: selfEntry.email }
          : await repository.findUser(viewerId).then((u) =>
              u ? { id: u.id, username: u.username, email: u.email } : null,
            );
        if (viewer) levelUsers.push(viewer);
      }
      let xpLevels = new Map<number, { info: LevelInfo; breakdown: XpBreakdown }>();
      try {
        xpLevels = (await levelsFor(levelUsers)).levels;
      } catch (error) {
        console.warn("[GAMIFICATION] Ranking sin niveles:", error instanceof Error ? error.message : error);
      }
      const levelOf = (id: number) => xpLevels.get(id)?.info ?? null;

      return {
        month: range.month,
        generatedAt: now().toISOString(),
        pointsTable: LEADERBOARD_POINTS,
        totalParticipants: ranked.length,
        entries: top.map((entry) => ({
          position: entry.position,
          userId: entry.userId,
          username: entry.username,
          avatarUrl: getFileUrl(entry.avatar),
          level: levelOf(entry.userId)?.level ?? null,
          levelKey: levelOf(entry.userId)?.key ?? null,
          levelName: levelOf(entry.userId)?.name ?? null,
          points: entry.points,
          isSelf: viewerId != null && entry.userId === viewerId,
        })),
        me: viewerId
          ? {
              position: selfEntry?.position ?? null,
              points: selfEntry?.points ?? 0,
              level: levelOf(viewerId)?.level ?? null,
              levelKey: levelOf(viewerId)?.key ?? null,
              levelName: levelOf(viewerId)?.name ?? null,
              breakdown: breakdowns.get(viewerId) ?? computeMonthlyPoints({}),
            }
          : null,
      };
    },

    async getRankPosition(userId) {
      const { ranked } = await computeRanking(toArgentinaMonth(now()));
      const entry = ranked.find((item) => item.userId === userId);
      return entry ? { position: entry.position, total: ranked.length } : null;
    },

    async getStreak(userId) {
      const user = await requireActiveUser(userId);
      const days = await repository.listActivityDays(user.id);
      return computeStreaks(days, toArgentinaDay(now()));
    },

    async evaluateBadgesForUser(userId) {
      const user = await repository.findUser(userId);
      if (!user || user.status === false) return [];
      const forumPosts = await forumPostsFromDb(user).catch(() => null);
      const { newlyAwarded } = await evaluateAndAward(user, forumPosts);
      return newlyAwarded;
    },
  };
};
