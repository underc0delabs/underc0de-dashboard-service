import { QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { isForumDbConfigured, queryForumDb } from "../../../helpers/forumSmfDb.js";
import type { DependencyManager } from "../../../dependencyManager.js";
import type { IGamificationActions } from "../../gamification/core/actions/gamificationActionsProvider.js";
import type { IForumBrowseService } from "../../forumBrowse/core/forumBrowseService.js";
import { SocialLookups } from "../../messages/infrastructure/socialLookups.js";
import { FriendProfileService, RECENT_TOPICS_MAX, type FriendProfileDeps } from "../core/friendProfile.js";
import type { IConnectionRepository } from "./repository/ConnectionRepository.js";

/** Fecha de aceptación de la amistad (Postgres 9.2, parametrizado). */
const friendsSince = async (a: number, b: number): Promise<Date | null> => {
  const rows = await sequelize.query<any>(
    `SELECT COALESCE("respondedAt", "updatedAt") AS since FROM "UserConnections"
      WHERE status = 'accepted'
        AND (("requesterId" = :a AND "addresseeId" = :b) OR ("requesterId" = :b AND "addresseeId" = :a))
      ORDER BY COALESCE("respondedAt", "updatedAt") ASC
      LIMIT 1`,
    { replacements: { a, b }, type: QueryTypes.SELECT },
  );
  return rows.length && rows[0].since ? new Date(rows[0].since) : null;
};

/** Filas de UserConnections entre dos usuarios, en cualquier sentido (Postgres 9.2, parametrizado). */
const connectionsBetween: FriendProfileDeps["connectionsBetween"] = async (a, b) => {
  const rows = await sequelize.query<any>(
    `SELECT id, "requesterId", "addresseeId", status FROM "UserConnections"
      WHERE ("requesterId" = :a AND "addresseeId" = :b) OR ("requesterId" = :b AND "addresseeId" = :a)`,
    { replacements: { a, b }, type: QueryTypes.SELECT },
  );
  return rows.map((r) => ({
    id: String(r.id),
    requesterId: Number(r.requesterId),
    addresseeId: Number(r.addresseeId),
    status: String(r.status),
  }));
};

/** Datos públicos del miembro en el foro (solo lectura). Respeta "ocultar mi estado" (show_online). */
const forumMemberInfo: FriendProfileDeps["forumMemberInfo"] = async (memberId) => {
  if (!isForumDbConfigured()) throw new Error("Base del foro no configurada");
  const rows = await queryForumDb(
    `SELECT date_registered, posts, last_login, show_online
       FROM {p}members WHERE id_member = ? AND is_activated = 1 LIMIT 1`,
    [memberId],
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    registeredAt: Number(r.date_registered) || 0,
    posts: Number(r.posts) || 0,
    lastLogin: Number(r.show_online) === 0 ? null : Number(r.last_login) || null,
  };
};

export const buildFriendProfileService = (dependencyManager: DependencyManager) => {
  const repo = dependencyManager.resolve("connectionRepository") as IConnectionRepository;
  const gamification = dependencyManager.resolve("gamificationActions") as IGamificationActions;
  const forumBrowse = dependencyManager.resolve("forumBrowseService") as IForumBrowseService;
  const social = SocialLookups();
  return FriendProfileService({
    connectionsBetween,
    friendsSince,
    findUser: (id) => repo.findActiveUserById(id),
    forumMemberOf: social.forumMemberOf,
    forumMemberInfo,
    // Sin viewer: solo secciones públicas (nunca las PRO ni las de staff).
    forumRecentTopics: async (memberId) => {
      const page = await forumBrowse.memberTopics(memberId, { page: "1" });
      return page.items.slice(0, RECENT_TOPICS_MAX).map((t) => ({
        topicId: t.topicId,
        subject: t.subject,
        boardName: t.boardName,
        lastPostAt: t.lastPostAt,
      }));
    },
    listFriends: (id) => repo.listFriends(id),
    level: (id) => gamification.getMyLevel(id),
    badges: (id) => gamification.getPublicBadges(id),
    ranking: (id) => gamification.getRankPosition(id),
    streak: (id) => gamification.getStreak(id),
  });
};
