import { DependencyManager } from "../../dependencyManager.js";
import { proxyForumList } from "../../helpers/forumApiProxy.js";
import { getForumDbConfig } from "../../helpers/forumSmfDb.js";
import type { IForumBrowseService } from "../forumBrowse/core/forumBrowseService.js";
import { ForumLibraryService } from "./core/forumLibraryService.js";
import { makeForumListFetcher } from "./core/forumListFetcher.js";
import { ForumLibraryRepository } from "./infrastructure/repository/ForumLibraryRepository.js";

/** Listado viejo: el foro PHP lo fuerza a la sección 121. Solo como respaldo. */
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
 *  - forumLibraryService (incluye el hook de push collectFollowedTopicReplyEvents).
 *    "Para vos" y el hook leen los temas recientes de todas las secciones públicas.
 */
export const ForumLibraryModuleInitializer = (dependencyManager: DependencyManager) => {
  const repository = ForumLibraryRepository();
  dependencyManager.register("forumLibraryRepository", repository);
  const fetchList = makeForumListFetcher({
    isForumDbConfigured: () => getForumDbConfig() !== null,
    // forumBrowse se registra después: se resuelve recién al usarlo.
    allBoards: (limit) =>
      (dependencyManager.resolve("forumBrowseService") as IForumBrowseService).recentListItems(limit),
    legacy: fetchForumListItems,
  });
  dependencyManager.register("forumLibraryService", ForumLibraryService(repository, fetchList));
};
