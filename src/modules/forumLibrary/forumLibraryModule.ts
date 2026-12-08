import { DependencyManager } from "../../dependencyManager.js";
import { proxyForumList } from "../../helpers/forumApiProxy.js";
import { ForumLibraryService } from "./core/forumLibraryService.js";
import { ForumLibraryRepository } from "./infrastructure/repository/ForumLibraryRepository.js";

/** Mismo board que usa la app (el foro lo fuerza a 121 igual). */
const FORUM_BOARD = 121;

export const fetchForumListItems = async (limit: number) => {
  const payload: any = await proxyForumList({ board: FORUM_BOARD, limit });
  if (payload?.error) {
    throw new Error(
      typeof payload.emsg === "string" ? payload.emsg : "El foro devolvió un error",
    );
  }
  return Array.isArray(payload?.emsg) ? (payload.emsg as Record<string, unknown>[]) : [];
};

/**
 * Registra:
 *  - forumLibraryRepository
 *  - forumLibraryService (incluye el hook de push collectFollowedTopicReplyEvents)
 */
export const ForumLibraryModuleInitializer = (dependencyManager: DependencyManager) => {
  const repository = ForumLibraryRepository();
  dependencyManager.register("forumLibraryRepository", repository);
  dependencyManager.register(
    "forumLibraryService",
    ForumLibraryService(repository, fetchForumListItems),
  );
};
