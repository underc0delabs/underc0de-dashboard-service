import { toPublicProfessionalProfile, type PublicProfessionalProfile } from "../../users/core/domain/professionalProfile.js";
import { ConnectionNotFoundException } from "./exceptions/ConnectionExceptions.js";
import { toPublicProfile } from "./helpers/publicProfile.js";
import { birthdayParts, type DayMonth } from "./domain/birthdays.js";
import { isValidUserId } from "./actions/connectionActionsProvider.js";

/**
 * Perfil de un amigo (GET /connections/friends/:userId/profile, contrato §1).
 *
 * Solo entre amigos aceptados (sin bloqueos): si no lo son, o el usuario no existe,
 * o está inactivo, siempre el mismo 404 (no se puede averiguar si una cuenta existe).
 * Cada bloque sale de una fuente distinta con Promise.allSettled: si una falla, ese
 * bloque es null y el resto se muestra igual.
 */

export interface FriendProfile {
  userId: number;
  username: string;
  displayName: string;
  avatar: string | null;
  isPro: boolean;
  forumMemberId: number | null;
  friendsSince: string | null;
  memberSince: string | null;
  birthday: DayMonth | null;
  level: { level: number; title: string; xp: number; nextLevelXp: number | null } | null;
  badges: Array<{ key: string; name: string; icon: string; earnedAt: string }>;
  ranking: { position: number; total: number } | null;
  streak: { current: number; best: number } | null;
  mutualFriends: {
    count: number;
    sample: Array<{ userId: number; username: string; displayName: string; avatar: string | null }>;
  } | null;
  professional: PublicProfessionalProfile | null;
  forum: {
    posts: number;
    lastActive: string | null;
    recentTopics: Array<{ topicId: number; subject: string; boardName: string; lastPostAt: string | null }>;
  } | null;
}

export interface ForumMemberPublicInfo {
  /** date_registered (segundos). */
  registeredAt: number;
  posts: number;
  /** last_login (segundos), null si el miembro oculta su actividad (show_online = 0). */
  lastLogin: number | null;
}

export interface FriendProfileDeps {
  areFriends(a: number, b: number): Promise<boolean>;
  /** Cuándo se aceptó la amistad (respondedAt de la fila aceptada). */
  friendsSince(a: number, b: number): Promise<Date | null>;
  /** Fila completa de Users (activo), o null. */
  findUser(userId: number): Promise<any | null>;
  forumMemberOf(userId: number): Promise<number | null>;
  forumMemberInfo(memberId: number): Promise<ForumMemberPublicInfo | null>;
  /** Últimos temas del miembro en secciones PÚBLICAS. */
  forumRecentTopics(memberId: number): Promise<Array<{ topicId: number; subject: string; boardName: string; lastPostAt: string | null }>>;
  listFriends(userId: number): Promise<any[]>;
  level(userId: number): Promise<{ level: number; name: string; xp: number; nextLevelXp: number | null }>;
  badges(userId: number): Promise<Array<{ id: string; name: string; icon: string; awardedAt: string }>>;
  ranking(userId: number): Promise<{ position: number; total: number } | null>;
  streak(userId: number): Promise<{ current: number; max: number }>;
  log?: Pick<Console, "warn">;
}

export const MUTUAL_SAMPLE_SIZE = 3;
export const RECENT_TOPICS_MAX = 5;

const iso = (value: unknown): string | null => {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

const isoFromUnix = (seconds: unknown): string | null => {
  const n = Math.floor(Number(seconds));
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
};

/** Amigos en común: intersección de las dos listas, sin las dos personas. */
export const mutualFriends = (mine: any[], theirs: any[], actorId: number, targetId: number) => {
  const theirIds = new Set(theirs.map((u) => Number(u.id)));
  const common = mine.filter((u) => {
    const id = Number(u.id);
    return theirIds.has(id) && id !== actorId && id !== targetId;
  });
  return {
    count: common.length,
    sample: common.slice(0, MUTUAL_SAMPLE_SIZE).map((u) => {
      const p = toPublicProfile(u);
      return { userId: p.id, username: p.username, displayName: p.displayName, avatar: p.avatarUrl };
    }),
  };
};

export const FriendProfileService = (deps: FriendProfileDeps) => {
  const log = deps.log ?? console;
  const notFound = () => new ConnectionNotFoundException("Perfil no encontrado");

  const settledValue = <T>(result: PromiseSettledResult<T>, block: string): T | null => {
    if (result.status === "fulfilled") return result.value;
    log.warn(
      `[FRIEND PROFILE] Bloque ${block} sin datos:`,
      result.reason instanceof Error ? result.reason.message : result.reason,
    );
    return null;
  };

  return {
    async get(actorId: number, targetId: number): Promise<FriendProfile> {
      if (!isValidUserId(actorId) || !isValidUserId(targetId) || actorId === targetId) throw notFound();
      if (!(await deps.areFriends(actorId, targetId))) throw notFound();
      const user = await deps.findUser(targetId);
      if (!user || user.status === false) throw notFound();

      const forumMemberP = deps.forumMemberOf(targetId);
      const forumInfoP = forumMemberP.then((id) => (id ? deps.forumMemberInfo(id) : null));
      const [
        forumMember,
        forumInfo,
        recentTopics,
        since,
        level,
        badges,
        ranking,
        streak,
        mine,
        theirs,
      ] = await Promise.allSettled([
        forumMemberP,
        forumInfoP,
        forumMemberP.then((id) => (id ? deps.forumRecentTopics(id) : [])),
        deps.friendsSince(actorId, targetId),
        deps.level(targetId),
        deps.badges(targetId),
        deps.ranking(targetId),
        deps.streak(targetId),
        deps.listFriends(actorId),
        deps.listFriends(targetId),
      ]);

      const profile = toPublicProfile(user);
      const memberId = settledValue(forumMember, "forumMember");
      const info = settledValue(forumInfo, "forumInfo");
      const topics = settledValue(recentTopics, "forumTopics");
      const lvl = settledValue(level, "level");
      const stk = settledValue(streak, "streak");
      const mineList = settledValue(mine, "mutual");
      const theirList = settledValue(theirs, "mutual");

      let professional: PublicProfessionalProfile | null = null;
      try {
        professional = toPublicProfessionalProfile(user);
      } catch (error) {
        log.warn("[FRIEND PROFILE] Perfil profesional ilegible:", error instanceof Error ? error.message : error);
      }

      return {
        userId: profile.id,
        username: profile.username,
        displayName: profile.displayName || profile.username,
        avatar: profile.avatarUrl,
        isPro: profile.isPro,
        forumMemberId: memberId ?? null,
        friendsSince: iso(settledValue(since, "friendsSince")),
        memberSince: (info && isoFromUnix(info.registeredAt)) || iso(user.createdAt),
        birthday: birthdayParts(user.birthday),
        level: lvl
          ? { level: lvl.level, title: lvl.name, xp: lvl.xp, nextLevelXp: lvl.nextLevelXp ?? null }
          : null,
        badges: (settledValue(badges, "badges") ?? []).map((b) => ({
          key: b.id,
          name: b.name,
          icon: b.icon,
          earnedAt: b.awardedAt,
        })),
        ranking: settledValue(ranking, "ranking"),
        streak: stk ? { current: stk.current, best: stk.max } : null,
        mutualFriends:
          mineList && theirList ? mutualFriends(mineList, theirList, actorId, targetId) : null,
        professional,
        forum:
          memberId && info
            ? {
                posts: Math.max(0, Math.floor(Number(info.posts) || 0)),
                lastActive: isoFromUnix(info.lastLogin),
                recentTopics: (topics ?? []).slice(0, RECENT_TOPICS_MAX),
              }
            : null,
      };
    },
  };
};

export type IFriendProfileService = ReturnType<typeof FriendProfileService>;
