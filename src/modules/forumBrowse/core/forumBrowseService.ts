import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import {
  boardWithDescendants,
  buildVisibleForum,
  CategoryNode,
  ForumStructure,
  VisibleForum,
} from "./domain/boardVisibility.js";
import {
  buildBooleanQuery,
  LIST_MAX_PAGE,
  PAGE_SIZE,
  parseBoardId,
  parsePage,
  parseSearchQuery,
  parseSort,
  parseTopicId,
  SEARCH_MAX_PAGE,
  searchWords,
  subjectLikePatterns,
  TOPIC_MAX_PAGE,
  TopicSort,
} from "./domain/browseInput.js";
import { bbcodeToPlainText, buildSnippet, plainInline } from "./domain/forumText.js";

/** Filas que devuelve la capa de datos (ya con tipos JS, sin convertir texto). */
export interface TopicRow {
  topicId: number;
  boardId: number;
  subject: string;
  replies: number;
  views: number;
  locked: boolean;
  approved: boolean;
  /** Aviso de "tema movido" (id_redirect_topic <> 0). */
  isMovedNotice: boolean;
  firstMsgId: number;
  lastPostTime: number;
  starterName: string;
  lastPosterName: string;
}

export interface PostRow {
  msgId: number;
  memberId: number;
  authorName: string;
  avatar: string | null;
  postedAt: number;
  body: string;
}

export interface BodyHit {
  topicId: number;
  msgId: number;
}

/**
 * Acceso a la base del foro. TODAS las consultas reciben la lista de secciones
 * públicas y filtran por ella (además de approved = 1); el servicio vuelve a
 * filtrar lo que vuelve, por las dudas.
 */
export interface ForumBrowseGateway {
  fetchStructure(): Promise<ForumStructure>;
  /** Temas cuyo asunto contiene TODAS las palabras, por última actividad. */
  searchSubjectTopics(boardIds: number[], likePatterns: string[], limit: number): Promise<number[]>;
  /** Temas con mensajes que matchean el FULLTEXT, por relevancia (uno por tema). */
  searchBodyTopics(boardIds: number[], booleanQuery: string, limit: number): Promise<BodyHit[]>;
  fetchTopicsByIds(topicIds: number[], boardIds: number[]): Promise<TopicRow[]>;
  fetchMessageBodies(msgIds: number[], boardIds: number[]): Promise<Map<number, string>>;
  listTopics(boardIds: number[], sort: TopicSort, offset: number, limit: number): Promise<TopicRow[]>;
  fetchTopic(topicId: number): Promise<TopicRow | null>;
  fetchPosts(topicId: number, boardId: number, offset: number, limit: number): Promise<PostRow[]>;
}

export interface TopicItem {
  topicId: number;
  subject: string;
  boardId: number;
  boardName: string;
  snippet: string;
  replies: number;
  views: number;
  lastPostAt: string | null;
  starterName: string;
  lastPosterName: string;
}

export interface TopicPage {
  items: TopicItem[];
  page: number;
  hasMore: boolean;
}

export interface TopicDetail {
  topic: {
    id: number;
    subject: string;
    boardId: number;
    boardName: string;
    replies: number;
    views: number;
    locked: boolean;
  };
  posts: {
    id: number;
    authorName: string;
    authorId: number | null;
    avatarUrl: string | null;
    postedAt: string | null;
    body: string;
  }[];
  page: number;
  hasMore: boolean;
}

export interface IForumBrowseService {
  boards(): Promise<{ categories: CategoryNode[] }>;
  search(query: Record<string, unknown>): Promise<TopicPage>;
  topics(query: Record<string, unknown>): Promise<TopicPage>;
  topic(id: unknown, query: Record<string, unknown>): Promise<TopicDetail>;
}

export const BOARDS_CACHE_MS = 5 * 60_000;

const notFound = (message: string) => new CodedError(ERROR_CODES.FRM_NOT_FOUND, message, 404);

const isoFromUnix = (seconds: number): string | null => {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(Math.floor(n) * 1000).toISOString();
};

const count = (n: unknown) => Math.max(0, Math.floor(Number(n) || 0));

/** Solo https (evita contenido mixto y que un avatar http rastree a quien lee). */
export const safeAvatarUrl = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > 255 || /[\s"'<>\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
};

export const ForumBrowseService = (
  gateway: ForumBrowseGateway,
  opts: { now?: () => number; cacheMs?: number } = {},
): IForumBrowseService => {
  const now = opts.now ?? Date.now;
  const cacheMs = opts.cacheMs ?? BOARDS_CACHE_MS;
  let cache: { at: number; forum: VisibleForum } | null = null;
  let inflight: Promise<VisibleForum> | null = null;

  const visibleForum = async (): Promise<VisibleForum> => {
    if (cache && now() - cache.at < cacheMs) return cache.forum;
    if (!inflight) {
      inflight = gateway
        .fetchStructure()
        .then((structure) => {
          const forum = buildVisibleForum(structure);
          cache = { at: now(), forum };
          return forum;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  };

  /** Secciones a consultar: todas las públicas, o la pedida + subsecciones (404 si no es pública). */
  const scope = (forum: VisibleForum, boardId: number | undefined): number[] => {
    if (boardId === undefined) return [...forum.visibleIds];
    const ids = boardWithDescendants(forum, boardId);
    if (ids.length === 0) throw notFound("La sección no existe");
    return ids;
  };

  const boardName = (forum: VisibleForum, id: number) =>
    plainInline(forum.boardsById.get(id)?.name ?? "", 200);

  const toItem = (forum: VisibleForum, row: TopicRow, snippet: string): TopicItem => ({
    topicId: row.topicId,
    subject: plainInline(row.subject, 300),
    boardId: row.boardId,
    boardName: boardName(forum, row.boardId),
    snippet,
    replies: count(row.replies),
    views: count(row.views),
    lastPostAt: isoFromUnix(row.lastPostTime),
    starterName: plainInline(row.starterName, 80),
    lastPosterName: plainInline(row.lastPosterName, 80),
  });

  /** Defensa extra: nada que no sea público, aprobado y real llega a la respuesta. */
  const isShowable = (forum: VisibleForum, row: TopicRow, allowed: Set<number>) =>
    row.approved && !row.isMovedNotice && forum.visibleIds.has(row.boardId) && allowed.has(row.boardId);

  return {
    async boards() {
      const forum = await visibleForum();
      return forum.tree;
    },

    async search(query) {
      const q = parseSearchQuery(query.q);
      const boardId = parseBoardId(query.board);
      const page = parsePage(query.page, SEARCH_MAX_PAGE);
      const forum = await visibleForum();
      const boardIds = scope(forum, boardId);
      const allowed = new Set(boardIds);

      const words = searchWords(q);
      const patterns = subjectLikePatterns(words);
      const booleanQuery = buildBooleanQuery(words);
      if (boardIds.length === 0 || (patterns.length === 0 && !booleanQuery)) {
        return { items: [], page, hasMore: false };
      }

      const need = page * PAGE_SIZE + 1;
      const subjectIds = patterns.length
        ? await gateway.searchSubjectTopics(boardIds, patterns, need)
        : [];
      const ordered: number[] = [...new Set(subjectIds)];
      const snippetMsg = new Map<number, number>();
      if (ordered.length < need && booleanQuery) {
        const hits = await gateway.searchBodyTopics(boardIds, booleanQuery, need);
        for (const hit of hits) {
          if (!snippetMsg.has(hit.topicId)) snippetMsg.set(hit.topicId, hit.msgId);
          if (!ordered.includes(hit.topicId)) ordered.push(hit.topicId);
        }
      }

      const pageIds = ordered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
      // En la última página permitida no se ofrece "más" (la siguiente daría 400).
      const hasMore = ordered.length > page * PAGE_SIZE && page < SEARCH_MAX_PAGE;
      if (pageIds.length === 0) return { items: [], page, hasMore: false };

      const rows = (await gateway.fetchTopicsByIds(pageIds, boardIds)).filter((r) =>
        isShowable(forum, r, allowed),
      );
      const byId = new Map(rows.map((r) => [r.topicId, r]));
      const msgFor = (r: TopicRow) =>
        subjectIds.includes(r.topicId) ? r.firstMsgId : snippetMsg.get(r.topicId) ?? r.firstMsgId;
      const bodies = await gateway.fetchMessageBodies(
        rows.map(msgFor).filter((id) => id > 0),
        boardIds,
      );
      const items = pageIds
        .map((id) => byId.get(id))
        .filter((r): r is TopicRow => r !== undefined)
        .map((r) => toItem(forum, r, buildSnippet(bodies.get(msgFor(r)) ?? "", words)));
      return { items, page, hasMore };
    },

    async topics(query) {
      const boardId = parseBoardId(query.board);
      const sort = parseSort(query.sort);
      const page = parsePage(query.page, LIST_MAX_PAGE);
      const forum = await visibleForum();
      const boardIds = scope(forum, boardId);
      if (boardIds.length === 0) return { items: [], page, hasMore: false };
      const allowed = new Set(boardIds);

      const rows = await gateway.listTopics(boardIds, sort, (page - 1) * PAGE_SIZE, PAGE_SIZE + 1);
      const hasMore = rows.length > PAGE_SIZE && page < LIST_MAX_PAGE;
      const pageRows = rows.slice(0, PAGE_SIZE).filter((r) => isShowable(forum, r, allowed));
      const bodies = await gateway.fetchMessageBodies(
        pageRows.map((r) => r.firstMsgId).filter((id) => id > 0),
        boardIds,
      );
      const items = pageRows.map((r) => toItem(forum, r, buildSnippet(bodies.get(r.firstMsgId) ?? "", [])));
      return { items, page, hasMore };
    },

    async topic(id, query) {
      const topicId = parseTopicId(id);
      const page = parsePage(query.page, TOPIC_MAX_PAGE);
      const forum = await visibleForum();
      const row = await gateway.fetchTopic(topicId);
      // Mismo 404 para inexistente, no aprobado, movido o de una sección privada.
      if (!row || row.topicId !== topicId || !isShowable(forum, row, forum.visibleIds)) {
        throw notFound("El tema no existe");
      }
      const posts = await gateway.fetchPosts(topicId, row.boardId, (page - 1) * PAGE_SIZE, PAGE_SIZE + 1);
      return {
        topic: {
          id: row.topicId,
          subject: plainInline(row.subject, 300),
          boardId: row.boardId,
          boardName: boardName(forum, row.boardId),
          replies: count(row.replies),
          views: count(row.views),
          locked: Boolean(row.locked),
        },
        posts: posts.slice(0, PAGE_SIZE).map((p) => ({
          id: p.msgId,
          authorName: plainInline(p.authorName, 80),
          authorId: p.memberId > 0 ? p.memberId : null,
          avatarUrl: safeAvatarUrl(p.avatar),
          postedAt: isoFromUnix(p.postedAt),
          body: bbcodeToPlainText(p.body),
        })),
        page,
        hasMore: posts.length > PAGE_SIZE && page < TOPIC_MAX_PAGE,
      };
    },
  };
};
