import { QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { getFileUrl } from "../../../helpers/file-url.js";
import { toPublicProfile } from "../../connections/core/helpers/publicProfile.js";

/**
 * Consultas a Postgres que comparten mensajes privados, el perfil de amigo y los
 * crons: vínculo cuenta ↔ miembro del foro (ForumAccountLinks, la única fuente de
 * identidad del foro) y amistad aceptada. Postgres 9.2: SQL simple y parametrizado.
 */

export interface AppUserCard {
  userId: number;
  forumMemberId: number | null;
  username: string;
  displayName: string;
  avatar: string | null;
}

const validIds = (list: number[]) =>
  [...new Set(list.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647))];

const toCard = (r: any): AppUserCard => {
  const profile = toPublicProfile(r);
  return {
    userId: profile.id,
    forumMemberId: r.forumMemberId == null ? null : Number(r.forumMemberId),
    username: profile.username,
    displayName: profile.displayName || profile.username,
    avatar: getFileUrl(r.avatar ?? null),
  };
};

export interface ISocialLookups {
  /** id_member vinculado a la cuenta (null si no tiene). */
  forumMemberOf(appUserId: number): Promise<number | null>;
  /** Cuentas ACTIVAS de la app vinculadas a esos miembros del foro. */
  appUsersByMembers(memberIds: number[]): Promise<Map<number, AppUserCard>>;
  /** Cuenta activa (con su miembro del foro si lo tiene). */
  appUser(appUserId: number): Promise<AppUserCard | null>;
  /** Amistad aceptada entre dos cuentas activas y sin bloqueo en ningún sentido. */
  areFriends(a: number, b: number): Promise<boolean>;
  /** Hay un bloqueo en cualquier sentido. */
  isBlockedBetween(a: number, b: number): Promise<boolean>;
  /** De `candidates`, quiénes son amigos aceptados (activos, sin bloqueo) de `userId`. */
  friendsAmong(userId: number, candidates: number[]): Promise<Set<number>>;
}

export const SocialLookups = (): ISocialLookups => ({
  async forumMemberOf(appUserId) {
    if (validIds([appUserId]).length === 0) return null;
    const rows = await sequelize.query<any>(
      `SELECT "forumMemberId" FROM "ForumAccountLinks" WHERE "appUserId" = :id LIMIT 1`,
      { replacements: { id: appUserId }, type: QueryTypes.SELECT },
    );
    const id = rows.length ? Number(rows[0].forumMemberId) : NaN;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  },

  async appUsersByMembers(memberIds) {
    const ids = validIds(memberIds).slice(0, 1000);
    const out = new Map<number, AppUserCard>();
    if (!ids.length) return out;
    const rows = await sequelize.query<any>(
      `SELECT u.id, u.username, u.name, u.lastname, u.avatar, u.is_pro, l."forumMemberId"
         FROM "ForumAccountLinks" l
         JOIN "Users" u ON u.id = l."appUserId" AND u.status = true
        WHERE l."forumMemberId" IN (:ids)`,
      { replacements: { ids }, type: QueryTypes.SELECT },
    );
    for (const r of rows) out.set(Number(r.forumMemberId), toCard(r));
    return out;
  },

  async appUser(appUserId) {
    if (validIds([appUserId]).length === 0) return null;
    const rows = await sequelize.query<any>(
      `SELECT u.id, u.username, u.name, u.lastname, u.avatar, u.is_pro, l."forumMemberId"
         FROM "Users" u
         LEFT JOIN "ForumAccountLinks" l ON l."appUserId" = u.id
        WHERE u.id = :id AND u.status = true
        LIMIT 1`,
      { replacements: { id: appUserId }, type: QueryTypes.SELECT },
    );
    return rows.length ? toCard(rows[0]) : null;
  },

  async areFriends(a, b) {
    if (validIds([a, b]).length !== 2) return false;
    const rows = await sequelize.query<any>(
      `SELECT
         (SELECT COUNT(*) FROM "UserConnections"
           WHERE status = 'accepted'
             AND (("requesterId" = :a AND "addresseeId" = :b) OR ("requesterId" = :b AND "addresseeId" = :a))) AS accepted,
         (SELECT COUNT(*) FROM "UserConnections"
           WHERE status = 'blocked'
             AND (("requesterId" = :a AND "addresseeId" = :b) OR ("requesterId" = :b AND "addresseeId" = :a))) AS blocked,
         (SELECT COUNT(*) FROM "Users" WHERE id IN (:a, :b) AND status = true) AS active`,
      { replacements: { a, b }, type: QueryTypes.SELECT },
    );
    const r = rows[0] ?? {};
    return Number(r.accepted) > 0 && Number(r.blocked) === 0 && Number(r.active) === 2;
  },

  async isBlockedBetween(a, b) {
    if (validIds([a, b]).length !== 2) return false;
    const rows = await sequelize.query<any>(
      `SELECT 1 AS x FROM "UserConnections"
        WHERE status = 'blocked'
          AND (("requesterId" = :a AND "addresseeId" = :b) OR ("requesterId" = :b AND "addresseeId" = :a))
        LIMIT 1`,
      { replacements: { a, b }, type: QueryTypes.SELECT },
    );
    return rows.length > 0;
  },

  async friendsAmong(userId, candidates) {
    const ids = validIds(candidates).filter((id) => id !== userId).slice(0, 1000);
    const out = new Set<number>();
    if (!ids.length || validIds([userId]).length === 0) return out;
    const rows = await sequelize.query<any>(
      `SELECT u.id FROM "Users" u
        WHERE u.id IN (:ids) AND u.status = true
          AND EXISTS (SELECT 1 FROM "UserConnections" c
                       WHERE c.status = 'accepted'
                         AND ((c."requesterId" = :me AND c."addresseeId" = u.id) OR (c."requesterId" = u.id AND c."addresseeId" = :me)))
          AND NOT EXISTS (SELECT 1 FROM "UserConnections" b
                           WHERE b.status = 'blocked'
                             AND ((b."requesterId" = :me AND b."addresseeId" = u.id) OR (b."requesterId" = u.id AND b."addresseeId" = :me)))
          AND EXISTS (SELECT 1 FROM "Users" me WHERE me.id = :me AND me.status = true)`,
      { replacements: { ids, me: userId }, type: QueryTypes.SELECT },
    );
    for (const r of rows) out.add(Number(r.id));
    return out;
  },
});
