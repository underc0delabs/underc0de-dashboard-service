import { Request } from "express";
import type { ForumViewer } from "../core/forumBrowseService.js";
import { isProUser } from "../../raffles/core/participantEntries.js";

/** Grupo PRO del foro (FORUM_PRO_GROUP_ID); null si no está configurado. */
export const forumProGroupId = (): number | null => {
  const id = Number(process.env.FORUM_PRO_GROUP_ID);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const PUBLIC: ForumViewer = { pro: false };
export const VIEWER_CACHE_MS = 60_000;
const VIEWER_CACHE_MAX = 5_000;

/**
 * Resuelve quién mira a partir del JWT ya validado (optionalAuth). Solo cuenta un
 * usuario de la app activo y con PRO (mismo criterio que los sorteos PRO). Los tokens
 * del panel no cuentan: sus ids se superponen con los de la app. Ante cualquier error,
 * vista pública. Se cachea 1 minuto por usuario.
 */
export const ForumViewerResolver = (
  userRepository: { getById: (id: string) => Promise<unknown> },
  opts: { now?: () => number } = {},
) => {
  const now = opts.now ?? Date.now;
  const cache = new Map<number, { at: number; viewer: ForumViewer }>();

  return async (req: Request): Promise<ForumViewer> => {
    const auth = (req as any).auth;
    if (!auth || auth.isDashboardUser || auth.isAdmin || auth.isNewUser) return PUBLIC;
    const id = Number(auth.id);
    if (!Number.isSafeInteger(id) || id <= 0 || forumProGroupId() === null) return PUBLIC;
    const hit = cache.get(id);
    if (hit && now() - hit.at < VIEWER_CACHE_MS) return hit.viewer;
    let viewer = PUBLIC;
    try {
      const user = (await userRepository.getById(String(id))) as { status?: unknown } | null;
      viewer = user && user.status !== false && isProUser(user) ? { pro: true } : PUBLIC;
    } catch {
      return PUBLIC;
    }
    if (cache.size >= VIEWER_CACHE_MAX) cache.clear();
    cache.set(id, { at: now(), viewer });
    return viewer;
  };
};

export type ForumViewerResolverFn = ReturnType<typeof ForumViewerResolver>;
