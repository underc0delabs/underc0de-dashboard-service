import {
  fetchForumDailyActivity,
  fetchForumLifetimeByIdentity,
  fetchForumMembersByIds,
  isForumDbConfigured,
} from "../../../../helpers/forumSmfDb.js";
import type { ForumDayActivity } from "../../core/domain/leaderboardPoints.js";

/**
 * Actividad del foro leída directo de su base (túnel de solo lectura). A diferencia de
 * ForumActivityGateway no necesita la sesión del usuario: sirve para el ranking, los
 * niveles de otros miembros y el barrido de insignias.
 *
 * Un miembro del foro se asocia a la cuenta de la app por nombre de usuario (igual que
 * el login, que usa el foro) y, si no, por email.
 */
export interface AppUserIdentity {
  id: number;
  username: string;
  email: string;
}

export interface ForumMonthlyMember {
  memberId: number;
  memberName: string;
  email: string;
  days: ForumDayActivity[];
}

export interface ForumLifetime {
  posts: number;
  topics: number;
}

export interface IForumDbGateway {
  isAvailable(): boolean;
  monthlyActivity(range: { start: Date; end: Date }): Promise<ForumMonthlyMember[]>;
  lifetimeFor(users: AppUserIdentity[]): Promise<Map<number, ForumLifetime>>;
}

const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();

/** Asocia cada usuario con un miembro: primero por nombre, después por email (1 a 1). */
export const matchUsersToMembers = <M extends { memberId: number; memberName: string; email: string }>(
  users: AppUserIdentity[],
  members: M[],
): Map<number, M> => {
  const byName = new Map<string, M>();
  const byEmail = new Map<string, M>();
  for (const m of members) {
    if (m.memberName) byName.set(lower(m.memberName), m);
    if (m.email) byEmail.set(lower(m.email), m);
  }
  const usedMembers = new Set<number>();
  const out = new Map<number, M>();
  // Pasada 1: nombre de usuario (es con lo que se inicia sesión).
  for (const u of users) {
    const m = u.username ? byName.get(lower(u.username)) : undefined;
    if (m && !usedMembers.has(m.memberId)) {
      out.set(u.id, m);
      usedMembers.add(m.memberId);
    }
  }
  // Pasada 2: email, solo para los que no se asociaron por nombre.
  for (const u of users) {
    if (out.has(u.id) || !u.email) continue;
    const m = byEmail.get(lower(u.email));
    if (m && !usedMembers.has(m.memberId)) {
      out.set(u.id, m);
      usedMembers.add(m.memberId);
    }
  }
  return out;
};

export const ForumDbGateway = (): IForumDbGateway => ({
  isAvailable: isForumDbConfigured,

  async monthlyActivity({ start, end }) {
    const rows = await fetchForumDailyActivity(
      Math.floor(start.getTime() / 1000),
      Math.floor(end.getTime() / 1000),
    );
    if (rows.length === 0) return [];
    const identities = await fetchForumMembersByIds(rows.map((r) => r.memberId));
    const byId = new Map(identities.map((m) => [m.memberId, m]));
    const members = new Map<number, ForumMonthlyMember>();
    for (const row of rows) {
      const identity = byId.get(row.memberId);
      if (!identity) continue;
      const member =
        members.get(row.memberId) ??
        { memberId: row.memberId, memberName: identity.memberName, email: identity.email, days: [] };
      member.days.push({ day: row.day, topics: row.topics, messages: row.messages });
      members.set(row.memberId, member);
    }
    return [...members.values()];
  },

  async lifetimeFor(users) {
    const out = new Map<number, ForumLifetime>();
    if (users.length === 0) return out;
    const rows = await fetchForumLifetimeByIdentity(
      users.map((u) => u.username).filter(Boolean),
      users.map((u) => u.email).filter(Boolean),
    );
    for (const [userId, member] of matchUsersToMembers(users, rows)) {
      out.set(userId, { posts: member.posts, topics: member.topics });
    }
    return out;
  },
});
