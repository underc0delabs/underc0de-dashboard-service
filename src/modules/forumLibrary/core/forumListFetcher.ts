import type { ForumListFetcher } from "./forumLibraryService.js";

/**
 * De dónde sale el listado para "Para vos" y para el hook de push:
 *  - con la base del foro configurada: temas recientes de TODAS las secciones
 *    públicas (forumBrowse, mismas reglas de visibilidad que /forum/topics);
 *  - sin base, o si la base falla: el listado viejo del foro PHP (`?action=list`,
 *    que el foro fija a la sección 121).
 */
export const makeForumListFetcher = (deps: {
  isForumDbConfigured: () => boolean;
  allBoards: ForumListFetcher;
  legacy: ForumListFetcher;
  warn?: (message: string) => void;
}): ForumListFetcher => {
  const warn = deps.warn ?? ((m: string) => console.warn(m));
  return async (limit, options) => {
    if (deps.isForumDbConfigured()) {
      try {
        return await deps.allBoards(limit, options);
      } catch (error) {
        const detail = (error as any)?.code ?? (error instanceof Error ? error.message : String(error));
        warn(`[forumLibrary] base del foro no disponible, uso el listado viejo: ${String(detail).slice(0, 200)}`);
      }
    }
    return deps.legacy(limit, options);
  };
};
