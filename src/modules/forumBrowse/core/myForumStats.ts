import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import type { CategoryNode, BoardNode } from "./domain/boardVisibility.js";
import { plainInline } from "./domain/forumText.js";
import { appUserIdOf, type ForumMemberOf, type MyTopicsAuth } from "./myTopics.js";

/**
 * Estadísticas del foro del propio usuario para la credencial (GET /users/me/forum-stats).
 *
 * Seguridad: igual que "Mis temas", el miembro del foro sale SOLO del token ya validado
 * y del vínculo ForumAccountLinks (nunca email ni nombre). No hay parámetros: no se
 * pueden pedir los datos de otro miembro.
 *
 * Definiciones:
 * - replies: mensajes del miembro menos temas que abrió (aprox.: si un moderador movió o
 *   fusionó mensajes puede diferir en pocos; nunca negativo).
 * - reputation: `rep` de smf_u0_member_stats (la reputación que calcula y muestra el foro
 *   de Underc0de; el karma de SMF no existe en SMF 2.1). null si no hay fila/tabla.
 * - lastPost: fecha del último mensaje aprobado; asunto y tema solo si está en una
 *   sección pública y el tema está aprobado (si no, solo la fecha).
 * - lastActivityAt: last_login del miembro (dato propio: lo ve aunque oculte su estado).
 */

export interface ForumStatsRaw {
  lastLogin: number;
  messageCount: number;
  topicsStarted: number;
  reputation: number | null;
  lastPost: {
    topicId: number;
    boardId: number;
    subject: string;
    posterTime: number;
    topicApproved: boolean;
  } | null;
}

export interface MyForumStats {
  /** false si la cuenta no tiene miembro del foro vinculado. */
  linked: boolean;
  replies: number | null;
  reputation: number | null;
  lastPost: { at: string; topicId: number | null; subject: string | null } | null;
  lastActivityAt: string | null;
}

export const UNLINKED_STATS: MyForumStats = {
  linked: false,
  replies: null,
  reputation: null,
  lastPost: null,
  lastActivityAt: null,
};

const isoFromUnix = (seconds: unknown): string | null => {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(Math.floor(n) * 1000).toISOString();
};

const nonNegInt = (n: unknown): number => Math.max(0, Math.floor(Number(n) || 0));

/** Ids de todas las secciones del árbol (incluidas subsecciones). */
export const boardIdsOfTree = (categories: CategoryNode[]): Set<number> => {
  const out = new Set<number>();
  const stack: BoardNode[] = [];
  for (const c of categories ?? []) stack.push(...(c.boards ?? []));
  while (stack.length) {
    const b = stack.pop()!;
    if (Number.isSafeInteger(b.id) && b.id > 0) out.add(b.id);
    if (Array.isArray(b.children)) stack.push(...b.children);
  }
  return out;
};

export const buildForumStats = (raw: ForumStatsRaw, publicBoardIds: Set<number>): MyForumStats => {
  const lp = raw.lastPost;
  const at = lp ? isoFromUnix(lp.posterTime) : null;
  const visible = Boolean(lp && lp.topicApproved && lp.topicId > 0 && publicBoardIds.has(lp.boardId));
  const subject = visible && lp ? plainInline(lp.subject, 200) : "";
  const rep = raw.reputation;
  return {
    linked: true,
    replies: Math.max(0, nonNegInt(raw.messageCount) - nonNegInt(raw.topicsStarted)),
    reputation: rep === null || !Number.isFinite(Number(rep)) ? null : nonNegInt(rep),
    lastPost: lp && at ? { at, topicId: visible ? lp.topicId : null, subject: subject || null } : null,
    lastActivityAt: isoFromUnix(raw.lastLogin),
  };
};

export const FORUM_STATS_CACHE_MS = 60_000;
const CACHE_MAX = 5000;

export const MyForumStatsHandler = (deps: {
  forumMemberOf: ForumMemberOf;
  /** null si el miembro no existe (o no está activado). */
  fetchRaw: (memberId: number) => Promise<ForumStatsRaw | null>;
  publicBoardIds: () => Promise<Set<number>>;
  now?: () => number;
  cacheMs?: number;
}) => {
  const now = deps.now ?? Date.now;
  const cacheMs = deps.cacheMs ?? FORUM_STATS_CACHE_MS;
  const cache = new Map<number, { at: number; stats: MyForumStats }>();

  return async (auth: MyTopicsAuth | undefined): Promise<MyForumStats> => {
    const appUserId = appUserIdOf(auth);
    if (appUserId === null) throw new CodedError(ERROR_CODES.AUTH_INVALID_TOKEN, "No autorizado", 401);
    const hit = cache.get(appUserId);
    if (hit && now() - hit.at < cacheMs) return hit.stats;

    const memberId = await deps.forumMemberOf(appUserId);
    let stats: MyForumStats;
    if (memberId === null || !Number.isSafeInteger(memberId) || memberId <= 0) {
      stats = UNLINKED_STATS;
    } else {
      const raw = await deps.fetchRaw(memberId);
      stats = raw ? buildForumStats(raw, await deps.publicBoardIds()) : UNLINKED_STATS;
    }
    if (cache.size >= CACHE_MAX) {
      for (const [k, v] of cache) if (now() - v.at >= cacheMs) cache.delete(k);
      if (cache.size >= CACHE_MAX) cache.clear();
    }
    cache.set(appUserId, { at: now(), stats });
    return stats;
  };
};
