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
  POPULAR_MAX_PAGE,
  SEARCH_MAX_PAGE,
  searchWords,
  subjectLikePatterns,
  TOPIC_MAX_PAGE,
  TopicSort,
} from "./domain/browseInput.js";
import { bbcodeToPlainText, buildSnippet, plainInline, sanitizeBbc, stripUnsafeChars } from "./domain/forumText.js";

/** Filas que devuelve la capa de datos (ya con tipos JS, sin convertir texto). */
export interface TopicRow {
  topicId: number;
  boardId: number;
  subject: string;
  replies: number;
  views: number;
  locked: boolean;
  approved: boolean;
  sticky: boolean;
  /** Aviso de "tema movido" (id_redirect_topic <> 0). */
  isMovedNotice: boolean;
  firstMsgId: number;
  lastMsgId: number;
  /** id_member de quien abrió el tema (0 = invitado). */
  starterId: number;
  firstPostTime: number;
  lastPostTime: number;
  starterName: string;
  lastPosterName: string;
  /** El primer mensaje tiene [img]. */
  hasImage: boolean;
  /** Mensaje marcado como mejor respuesta (0 = ninguno). */
  bestMsgId: number;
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
  /** Temas con más respuestas desde `sinceUnix`, de mayor a menor. */
  popularTopicIds(boardIds: number[], sinceUnix: number, limit: number): Promise<number[]>;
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
  hasImage: boolean;
  solved: boolean;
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
    starterId: number | null;
    starterName: string;
    firstPostAt: string | null;
    /** Pista: un miembro común puede responder (sección lo permite y el tema no está cerrado). */
    canReply: boolean;
    bestAnswerMsgId: number | null;
  };
  posts: {
    id: number;
    authorName: string;
    authorId: number | null;
    avatarUrl: string | null;
    postedAt: string | null;
    isStarter: boolean;
    /** Texto plano (búsqueda / respaldo). */
    body: string;
    /** BBCode del foro (htmlspecialchars + <br />) para el renderer de la app. */
    bbc: string;
  }[];
  page: number;
  hasMore: boolean;
}

/**
 * Quién mira. `pro` lo resuelve el servidor (usuario de la app con PRO activo); sin
 * viewer, o sin grupo PRO configurado, se ve solo lo público.
 */
export interface ForumViewer {
  pro: boolean;
}

export interface IForumBrowseService {
  boards(viewer?: ForumViewer): Promise<{ categories: CategoryNode[] }>;
  search(query: Record<string, unknown>, viewer?: ForumViewer): Promise<TopicPage>;
  topics(query: Record<string, unknown>, viewer?: ForumViewer): Promise<TopicPage>;
  topic(id: unknown, query: Record<string, unknown>, viewer?: ForumViewer): Promise<TopicDetail>;
  /** Temas recientes de TODAS las secciones públicas, con el formato de `?action=list`. */
  recentListItems(limit: number): Promise<Record<string, unknown>[]>;
}

export const BOARDS_CACHE_MS = 5 * 60_000;
export const POPULAR_CACHE_MS = 10 * 60_000;
export const POPULAR_WINDOW_DAYS = 30;
export const FEED_MAX_ITEMS = 100;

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

const unixOrZero = (seconds: number) => {
  const n = Math.floor(Number(seconds));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Item con el formato de `?action=list` del foro PHP (lo que esperan toForumTopic y
 * el parser de la app): asunto en base64 con entidades, nombres con entidades.
 * Se agregan id_board y board_name (texto plano). Sin emails ni IPs.
 */
export const toListItem = (row: TopicRow, boardNameText: string): Record<string, unknown> => {
  const first = unixOrZero(row.firstPostTime);
  const last = unixOrZero(row.lastPostTime) || first;
  const iso = (n: number) => (n > 0 ? new Date(n * 1000).toISOString() : null);
  const subject = stripUnsafeChars(row.subject).slice(0, 1000);
  return {
    id_topic: row.topicId,
    subject: Buffer.from(subject, "utf8").toString("base64"),
    poster_name: stripUnsafeChars(row.starterName).slice(0, 255),
    id_member_started: row.starterId > 0 ? row.starterId : 0,
    first_poster_time: first,
    first_poster_time_iso: iso(first),
    last_poster_time: last,
    last_poster_time_iso: iso(last),
    // Igual que el proxy de /forum/list: fecha de creación del tema.
    poster_time: first,
    id_last_msg: row.lastMsgId,
    last_poster_name: stripUnsafeChars(row.lastPosterName).slice(0, 255),
    num_replies: count(row.replies),
    num_views: count(row.views),
    locked: row.locked ? 1 : 0,
    is_sticky: row.sticky ? 1 : 0,
    id_board: row.boardId,
    board_name: boardNameText,
    has_image: Boolean(row.hasImage),
    solved: row.bestMsgId > 0,
  };
};

export const ForumBrowseService = (
  gateway: ForumBrowseGateway,
  opts: { now?: () => number; cacheMs?: number; proGroupId?: () => number | null } = {},
): IForumBrowseService => {
  const now = opts.now ?? Date.now;
  const cacheMs = opts.cacheMs ?? BOARDS_CACHE_MS;
  const proGroupId = opts.proGroupId ?? (() => null);
  /** Ids de "populares" por alcance (una entrada por sección pedida + la general: acotado). */
  const popularCache = new Map<string, { at: number; ids: number[] }>();
  /** Dos vistas cacheadas: la pública y la PRO (misma estructura, distinto filtro). */
  type Tier = "public" | "pro";
  const cache = new Map<Tier, { at: number; forum: VisibleForum }>();
  const inflight = new Map<Tier, Promise<VisibleForum>>();

  const visibleForum = async (viewer?: ForumViewer): Promise<VisibleForum> => {
    const group = viewer?.pro === true ? proGroupId() : null;
    const tier: Tier = group ? "pro" : "public";
    const hit = cache.get(tier);
    if (hit && now() - hit.at < cacheMs) return hit.forum;
    let pending = inflight.get(tier);
    if (!pending) {
      pending = gateway
        .fetchStructure()
        .then((structure) => {
          const forum = buildVisibleForum(structure, group);
          cache.set(tier, { at: now(), forum });
          return forum;
        })
        .finally(() => {
          inflight.delete(tier);
        });
      inflight.set(tier, pending);
    }
    return pending;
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
    hasImage: Boolean(row.hasImage),
    solved: row.bestMsgId > 0,
  });

  /** Ids de populares del alcance, cacheados (la consulta agrupa 30 días de mensajes). */
  const popularIds = async (forum: VisibleForum, boardIds: number[]): Promise<number[]> => {
    const key = [...boardIds].sort((a, b) => a - b).join(",");
    const hit = popularCache.get(key);
    if (hit && now() - hit.at < POPULAR_CACHE_MS) return hit.ids;
    const since = Math.floor(now() / 1000) - POPULAR_WINDOW_DAYS * 86_400;
    const ids = await gateway.popularTopicIds(boardIds, since, POPULAR_MAX_PAGE * PAGE_SIZE + 1);
    // Tope de entradas: como mucho una por sección visible + la general, por vista.
    if (popularCache.size > 2 * (forum.visibleIds.size + 1)) popularCache.clear();
    popularCache.set(key, { at: now(), ids });
    return ids;
  };

  /** Defensa extra: nada que no sea público, aprobado y real llega a la respuesta. */
  const isShowable = (forum: VisibleForum, row: TopicRow, allowed: Set<number>) =>
    row.approved && !row.isMovedNotice && forum.visibleIds.has(row.boardId) && allowed.has(row.boardId);

  return {
    async boards(viewer) {
      const forum = await visibleForum(viewer);
      return forum.tree;
    },

    async search(query, viewer) {
      const q = parseSearchQuery(query.q);
      const boardId = parseBoardId(query.board);
      const page = parsePage(query.page, SEARCH_MAX_PAGE);
      const forum = await visibleForum(viewer);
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

    async topics(query, viewer) {
      const boardId = parseBoardId(query.board);
      const sort = parseSort(query.sort);
      const page = parsePage(query.page, LIST_MAX_PAGE);
      const forum = await visibleForum(viewer);
      const boardIds = scope(forum, boardId);
      if (boardIds.length === 0) return { items: [], page, hasMore: false };
      const allowed = new Set(boardIds);

      if (sort === "popular") {
        if (page > POPULAR_MAX_PAGE) return { items: [], page, hasMore: false };
        const all = await popularIds(forum, boardIds);
        const pageIds = all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
        if (pageIds.length === 0) return { items: [], page, hasMore: false };
        const found = new Map(
          (await gateway.fetchTopicsByIds(pageIds, boardIds))
            .filter((r) => isShowable(forum, r, allowed))
            .map((r) => [r.topicId, r]),
        );
        const ordered = pageIds.map((id) => found.get(id)).filter((r): r is TopicRow => r !== undefined);
        const bodies = await gateway.fetchMessageBodies(
          ordered.map((r) => r.firstMsgId).filter((id) => id > 0),
          boardIds,
        );
        return {
          items: ordered.map((r) => toItem(forum, r, buildSnippet(bodies.get(r.firstMsgId) ?? "", []))),
          page,
          hasMore: all.length > page * PAGE_SIZE && page < POPULAR_MAX_PAGE,
        };
      }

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

    async topic(id, query, viewer) {
      const topicId = parseTopicId(id);
      const page = parsePage(query.page, TOPIC_MAX_PAGE);
      const forum = await visibleForum(viewer);
      const row = await gateway.fetchTopic(topicId);
      // Mismo 404 para inexistente, no aprobado, movido o de una sección que no ve.
      if (!row || row.topicId !== topicId || !isShowable(forum, row, forum.visibleIds)) {
        throw notFound("El tema no existe");
      }
      const posts = await gateway.fetchPosts(topicId, row.boardId, (page - 1) * PAGE_SIZE, PAGE_SIZE + 1);
      const starterId = row.starterId > 0 ? row.starterId : null;
      const boardCanReply = forum.postingById.get(row.boardId)?.canReply ?? false;
      return {
        topic: {
          id: row.topicId,
          subject: plainInline(row.subject, 300),
          boardId: row.boardId,
          boardName: boardName(forum, row.boardId),
          replies: count(row.replies),
          views: count(row.views),
          locked: Boolean(row.locked),
          starterId,
          starterName: plainInline(row.starterName, 80),
          firstPostAt: isoFromUnix(row.firstPostTime),
          canReply: boardCanReply && !row.locked,
          bestAnswerMsgId: row.bestMsgId > 0 ? row.bestMsgId : null,
        },
        posts: posts.slice(0, PAGE_SIZE).map((p) => ({
          id: p.msgId,
          authorName: plainInline(p.authorName, 80),
          authorId: p.memberId > 0 ? p.memberId : null,
          avatarUrl: safeAvatarUrl(p.avatar),
          postedAt: isoFromUnix(p.postedAt),
          isStarter: starterId !== null && p.memberId === starterId,
          body: bbcodeToPlainText(p.body),
          bbc: sanitizeBbc(p.body),
        })),
        page,
        hasMore: posts.length > PAGE_SIZE && page < TOPIC_MAX_PAGE,
      };
    },

    async recentListItems(limit) {
      const n = Math.max(1, Math.min(FEED_MAX_ITEMS, Math.floor(Number(limit) || 0)));
      const forum = await visibleForum();
      const boardIds = [...forum.visibleIds];
      if (boardIds.length === 0) return [];
      const rows = (await gateway.listTopics(boardIds, "recent", 0, n)).filter((r) =>
        isShowable(forum, r, forum.visibleIds),
      );
      return rows.slice(0, n).map((r) => toListItem(r, boardName(forum, r.boardId)));
    },
  };
};
