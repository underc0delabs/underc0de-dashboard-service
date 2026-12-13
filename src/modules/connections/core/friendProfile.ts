import { toPublicProfessionalProfile, type PublicProfessionalProfile } from "../../users/core/domain/professionalProfile.js";
import { ConnectionNotFoundException } from "./exceptions/ConnectionExceptions.js";
import { toPublicProfile } from "./helpers/publicProfile.js";
import { birthdayParts, type DayMonth } from "./domain/birthdays.js";
import { isValidUserId } from "./actions/connectionActionsProvider.js";

/**
 * Perfil de un usuario de la app (contrato §1):
 * - GET /connections/users/:userId/profile: cualquier usuario activo. Amigos (y uno mismo)
 *   ven el perfil completo; el resto, solo lo básico (FRIENDS_ONLY_BLOCKS en null).
 * - GET /connections/friends/:userId/profile: versión vieja, solo amigos (apps anteriores).
 *
 * Bloqueo en cualquier sentido, usuario inexistente o inactivo (o quien llama inactivo):
 * siempre el mismo 404 (no se puede averiguar si una cuenta existe).
 * Cada bloque sale de una fuente distinta con Promise.allSettled: si una falla, ese
 * bloque es null y el resto se muestra igual.
 */

export type ProfileRelationship = "self" | "friend" | "request_sent" | "request_received" | "none";

export interface ConnectionRowLite {
  id: string;
  requesterId: number;
  addresseeId: number;
  status: string;
}

export interface FriendProfile {
  relationship: ProfileRelationship;
  /** Solicitud pendiente que el otro te mandó (para aceptarla). Solo con request_received. */
  incomingRequestId: string | null;
  /** Solicitud pendiente que vos mandaste (para cancelarla). Solo con request_sent. */
  outgoingRequestId: string | null;
  userId: number;
  username: string;
  displayName: string;
  avatar: string | null;
  isPro: boolean;
  forumMemberId: number | null;
  friendsSince: string | null;
  memberSince: string | null;
  birthday: DayMonth | null;
  /** Para no amigos solo level y title (xp y nextLevelXp en null). */
  level: { level: number; title: string; xp: number | null; nextLevelXp: number | null } | null;
  /** null para no amigos. */
  badges: Array<{ key: string; name: string; icon: string; earnedAt: string }> | null;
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
  /** Filas de UserConnections entre los dos (cualquier sentido y estado). */
  connectionsBetween(a: number, b: number): Promise<ConnectionRowLite[]>;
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

/** Relación vista desde `actorId`. Bloqueo en cualquier sentido → "blocked" (el caller responde 404). */
export const relationshipFrom = (
  rows: ConnectionRowLite[],
  actorId: number,
  targetId: number,
): { relationship: Exclude<ProfileRelationship, "self"> | "blocked"; incomingRequestId: string | null; outgoingRequestId: string | null } => {
  const none = { incomingRequestId: null, outgoingRequestId: null };
  const between = rows.filter(
    (r) =>
      (Number(r.requesterId) === actorId && Number(r.addresseeId) === targetId) ||
      (Number(r.requesterId) === targetId && Number(r.addresseeId) === actorId),
  );
  if (between.some((r) => r.status === "blocked")) return { relationship: "blocked", ...none };
  if (between.some((r) => r.status === "accepted")) return { relationship: "friend", ...none };
  const incoming = between.find((r) => r.status === "pending" && Number(r.requesterId) === targetId);
  if (incoming) return { relationship: "request_received", incomingRequestId: String(incoming.id), outgoingRequestId: null };
  const outgoing = between.find((r) => r.status === "pending" && Number(r.requesterId) === actorId);
  if (outgoing) return { relationship: "request_sent", incomingRequestId: null, outgoingRequestId: String(outgoing.id) };
  return { relationship: "none", ...none };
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
    /**
     * `friendsOnly`: la ruta vieja (/friends/:userId/profile): 404 si no son amigos (ni uno mismo).
     * Sin `friendsOnly`: cualquier usuario activo; solo amigos y uno mismo ven el perfil completo.
     */
    async get(actorId: number, targetId: number, options: { friendsOnly?: boolean } = {}): Promise<FriendProfile> {
      if (!isValidUserId(actorId) || !isValidUserId(targetId)) throw notFound();
      const isSelf = actorId === targetId;
      if (isSelf && options.friendsOnly) throw notFound();

      let rel: ReturnType<typeof relationshipFrom> = { relationship: "none", incomingRequestId: null, outgoingRequestId: null };
      if (!isSelf) {
        rel = relationshipFrom(await deps.connectionsBetween(actorId, targetId), actorId, targetId);
        if (rel.relationship === "blocked") throw notFound();
        if (options.friendsOnly && rel.relationship !== "friend") throw notFound();
      }
      // Las dos cuentas tienen que estar activas (quien llama también).
      const [user, actor] = await Promise.all([
        deps.findUser(targetId),
        isSelf ? null : deps.findUser(actorId),
      ]);
      if (!user || user.status === false) throw notFound();
      if (!isSelf && (!actor || actor.status === false)) throw notFound();

      const relationship: ProfileRelationship = isSelf ? "self" : (rel.relationship as ProfileRelationship);
      const full = relationship === "self" || relationship === "friend";
      const isFriend = relationship === "friend";
      // Para no amigos NI se consultan los bloques reservados a amigos.
      const skip = Promise.resolve(null);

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
        full ? forumMemberP.then((id) => (id ? deps.forumRecentTopics(id) : [])) : skip,
        isFriend ? deps.friendsSince(actorId, targetId) : skip,
        deps.level(targetId),
        full ? deps.badges(targetId) : skip,
        full ? deps.ranking(targetId) : skip,
        full ? deps.streak(targetId) : skip,
        isFriend ? deps.listFriends(actorId) : skip,
        isFriend ? deps.listFriends(targetId) : skip,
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

      const badgeList = settledValue(badges, "badges");
      return {
        relationship,
        incomingRequestId: rel.incomingRequestId,
        outgoingRequestId: rel.outgoingRequestId,
        userId: profile.id,
        username: profile.username,
        displayName: profile.displayName || profile.username,
        avatar: profile.avatarUrl,
        isPro: profile.isPro,
        forumMemberId: memberId ?? null,
        friendsSince: isFriend ? iso(settledValue(since, "friendsSince")) : null,
        memberSince: (info && isoFromUnix(info.registeredAt)) || iso(user.createdAt),
        birthday: full ? birthdayParts(user.birthday) : null,
        level: lvl
          ? full
            ? { level: lvl.level, title: lvl.name, xp: lvl.xp, nextLevelXp: lvl.nextLevelXp ?? null }
            : { level: lvl.level, title: lvl.name, xp: null, nextLevelXp: null }
          : null,
        badges: !full ? null : (badgeList ?? []).map((b) => ({
          key: b.id,
          name: b.name,
          icon: b.icon,
          earnedAt: b.awardedAt,
        })),
        ranking: full ? settledValue(ranking, "ranking") : null,
        streak: full && stk ? { current: stk.current, best: stk.max } : null,
        mutualFriends:
          isFriend && mineList && theirList ? mutualFriends(mineList, theirList, actorId, targetId) : null,
        professional,
        forum:
          full && memberId && info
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
