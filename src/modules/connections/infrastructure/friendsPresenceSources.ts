import type { DependencyManager } from "../../../dependencyManager.js";
import { fetchMembersPresenceRaw } from "../../../helpers/forumSmfDb.js";
import { ForumLinkRepository } from "../../forumLink/infrastructure/forumLinkRepository.js";
import { createFriendsPresenceService } from "../core/friendsPresence.js";
import type { IConnectionRepository } from "./repository/ConnectionRepository.js";

/** Conectados entre los amigos de quien llama. Caché de 30 s por usuario. */
export const buildFriendsPresenceService = (dependencyManager: DependencyManager) => {
  const repo = dependencyManager.resolve("connectionRepository") as IConnectionRepository;
  const links = ForumLinkRepository();
  return createFriendsPresenceService(
    {
      listFriendIds: async (actorId) => {
        // Quien llama tiene que estar activo (igual que GET /connections/friends).
        if (!(await repo.findActiveUserById(actorId))) return [];
        const friends = await repo.listFriends(actorId);
        return friends.map((u) => Number(u.id)).filter((id) => id !== actorId);
      },
      forumMembersOf: async (appUserIds) => {
        const byUser = await links.findByUsers(appUserIds);
        const out = new Map<number, number>();
        for (const [userId, link] of byUser) out.set(userId, Number(link.forumMemberId));
        return out;
      },
      fetchPresence: fetchMembersPresenceRaw,
    },
    { ttlMs: 30_000 },
  );
};
