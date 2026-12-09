import type { RowDataPacket } from "mysql2/promise";
import { getForumDbAccess } from "../../../helpers/forumSmfDb.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { RawBoard, RawCategory } from "../core/domain/boardVisibility.js";
import { BodyHit, ForumBrowseGateway, PostRow, TopicRow } from "../core/forumBrowseService.js";

/**
 * Lecturas del foro SMF para secciones, búsqueda y temas. Solo SELECT, siempre con
 * parámetros (?); los nombres de tabla salen de la configuración del servidor.
 *
 * Tiempo máximo: el cliente corta a los QUERY_TIMEOUT_MS (mysql2) y, en MySQL 5.7+,
 * el hint MAX_EXECUTION_TIME frena la consulta también del lado del servidor (en
 * otros motores es un comentario y no hace nada).
 */
const QUERY_TIMEOUT_MS = 5000;
const SERVER_MAX_MS = 4000;
/** Mensajes candidatos de la búsqueda FULLTEXT antes de agrupar por tema. */
const BODY_CANDIDATES = 1000;
const SNIPPET_BODY_CHARS = 6000;

const unavailable = () =>
  new CodedError(ERROR_CODES.FRM_UNAVAILABLE, "El foro no está disponible en este momento", 503);

const access = () => {
  const a = getForumDbAccess();
  if (!a) throw unavailable();
  return a;
};

const run = async (sql: string, values: unknown[] = []): Promise<RowDataPacket[]> => {
  const { db } = access();
  const [rows] = await db.query<RowDataPacket[]>({ sql, timeout: QUERY_TIMEOUT_MS }, values);
  return rows;
};

const ids = (list: number[]) => list.filter((n) => Number.isSafeInteger(n) && n > 0);
const inList = (list: number[]) => list.map(() => "?").join(", ");
const str = (v: unknown) => (v == null ? "" : Buffer.isBuffer(v) ? v.toString("utf8") : String(v));
const num = (v: unknown) => Number(v) || 0;

const topicSelect = (t: (name: string) => string) => `
  SELECT /*+ MAX_EXECUTION_TIME(${SERVER_MAX_MS}) */
         t.id_topic, t.id_board, t.num_replies, t.num_views, t.locked, t.approved,
         t.id_redirect_topic, t.id_first_msg,
         mf.subject,
         COALESCE(NULLIF(ml.poster_time, 0), mf.poster_time, 0) AS last_time,
         COALESCE(NULLIF(ms.real_name, ''), mf.poster_name) AS starter_name,
         COALESCE(NULLIF(mlm.real_name, ''), ml.poster_name, mf.poster_name) AS last_poster_name
    FROM ${t("topics")} t
    JOIN ${t("messages")} mf ON mf.id_msg = t.id_first_msg
    LEFT JOIN ${t("messages")} ml ON ml.id_msg = t.id_last_msg
    LEFT JOIN ${t("members")} ms ON ms.id_member = mf.id_member AND mf.id_member > 0
    LEFT JOIN ${t("members")} mlm ON mlm.id_member = ml.id_member AND ml.id_member > 0`;

const toTopicRow = (r: RowDataPacket): TopicRow => ({
  topicId: num(r.id_topic),
  boardId: num(r.id_board),
  subject: str(r.subject),
  replies: num(r.num_replies),
  views: num(r.num_views),
  locked: num(r.locked) !== 0,
  approved: num(r.approved) === 1,
  isMovedNotice: num(r.id_redirect_topic) !== 0,
  firstMsgId: num(r.id_first_msg),
  lastPostTime: num(r.last_time),
  starterName: str(r.starter_name),
  lastPosterName: str(r.last_poster_name),
});

export const ForumBrowseSmfGateway = (): ForumBrowseGateway => ({
  async fetchStructure() {
    const { table } = access();
    const [categories, boards, recycle] = await Promise.all([
      run(`SELECT id_cat, name, cat_order FROM ${table("categories")}`),
      // SELECT *: deny_member_groups solo existe en SMF 2.1; si falta, se toma vacío.
      run(`SELECT * FROM ${table("boards")}`),
      // La papelera se excluye aunque recycle_enable esté apagado.
      run(`SELECT value FROM ${table("settings")} WHERE variable = 'recycle_board' LIMIT 1`),
    ]);
    return {
      recycleBoardId: num(recycle[0]?.value),
      categories: categories.map(
        (r): RawCategory => ({ id: num(r.id_cat), name: str(r.name), order: num(r.cat_order) }),
      ),
      boards: boards.map(
        (r): RawBoard => ({
          id: num(r.id_board),
          categoryId: num(r.id_cat),
          parentId: num(r.id_parent),
          order: num(r.board_order),
          name: str(r.name),
          description: str(r.description),
          memberGroups: str(r.member_groups),
          denyMemberGroups: str(r.deny_member_groups),
          redirect: str(r.redirect),
          numTopics: num(r.num_topics),
          numPosts: num(r.num_posts),
        }),
      ),
    };
  },

  async searchSubjectTopics(boardIdsIn, likePatterns, limit) {
    const boardIds = ids(boardIdsIn);
    if (!boardIds.length || !likePatterns.length) return [];
    const { table } = access();
    const rows = await run(
      `SELECT /*+ MAX_EXECUTION_TIME(${SERVER_MAX_MS}) */ t.id_topic
         FROM ${table("topics")} t
         JOIN ${table("messages")} mf ON mf.id_msg = t.id_first_msg
        WHERE t.id_board IN (${inList(boardIds)})
          AND t.approved = 1 AND t.id_redirect_topic = 0
          ${likePatterns.map(() => "AND mf.subject LIKE ?").join("\n          ")}
        ORDER BY t.id_last_msg DESC
        LIMIT ?`,
      [...boardIds, ...likePatterns, Math.max(1, Math.min(500, Math.floor(limit)))],
    );
    return rows.map((r) => num(r.id_topic)).filter((n) => n > 0);
  },

  async searchBodyTopics(boardIdsIn, booleanQuery, limit): Promise<BodyHit[]> {
    const boardIds = ids(boardIdsIn);
    if (!boardIds.length || !booleanQuery) return [];
    const { table } = access();
    const rows = await run(
      `SELECT /*+ MAX_EXECUTION_TIME(${SERVER_MAX_MS}) */ m.id_topic, m.id_msg
         FROM ${table("messages")} m
         JOIN ${table("topics")} t ON t.id_topic = m.id_topic
        WHERE MATCH(m.body) AGAINST(? IN BOOLEAN MODE)
          AND m.approved = 1
          AND m.id_board IN (${inList(boardIds)})
          AND t.approved = 1 AND t.id_redirect_topic = 0
        ORDER BY MATCH(m.body) AGAINST(? IN BOOLEAN MODE) DESC, m.id_msg DESC
        LIMIT ?`,
      [booleanQuery, ...boardIds, booleanQuery, BODY_CANDIDATES],
    );
    const out: BodyHit[] = [];
    const seen = new Set<number>();
    for (const r of rows) {
      const topicId = num(r.id_topic);
      if (topicId <= 0 || seen.has(topicId)) continue;
      seen.add(topicId);
      out.push({ topicId, msgId: num(r.id_msg) });
      if (out.length >= limit) break;
    }
    return out;
  },

  async fetchTopicsByIds(topicIdsIn, boardIdsIn) {
    const topicIds = ids(topicIdsIn);
    const boardIds = ids(boardIdsIn);
    if (!topicIds.length || !boardIds.length) return [];
    const { table } = access();
    const rows = await run(
      `${topicSelect(table)}
        WHERE t.id_topic IN (${inList(topicIds)})
          AND t.id_board IN (${inList(boardIds)})
          AND t.approved = 1 AND t.id_redirect_topic = 0`,
      [...topicIds, ...boardIds],
    );
    return rows.map(toTopicRow);
  },

  async fetchMessageBodies(msgIdsIn, boardIdsIn) {
    const msgIds = ids(msgIdsIn);
    const boardIds = ids(boardIdsIn);
    const out = new Map<number, string>();
    if (!msgIds.length || !boardIds.length) return out;
    const { table } = access();
    const rows = await run(
      `SELECT id_msg, LEFT(body, ${SNIPPET_BODY_CHARS}) AS body
         FROM ${table("messages")}
        WHERE id_msg IN (${inList(msgIds)})
          AND id_board IN (${inList(boardIds)})
          AND approved = 1`,
      [...msgIds, ...boardIds],
    );
    for (const r of rows) out.set(num(r.id_msg), str(r.body));
    return out;
  },

  async listTopics(boardIdsIn, sort, offset, limit) {
    const boardIds = ids(boardIdsIn);
    if (!boardIds.length) return [];
    const { table } = access();
    const unanswered = sort === "unanswered";
    const rows = await run(
      `${topicSelect(table)}
        WHERE t.id_board IN (${inList(boardIds)})
          AND t.approved = 1 AND t.id_redirect_topic = 0
          ${unanswered ? "AND t.num_replies = 0" : ""}
        ORDER BY ${unanswered ? "t.id_first_msg" : "t.id_last_msg"} DESC
        LIMIT ? OFFSET ?`,
      [...boardIds, Math.max(1, Math.min(100, Math.floor(limit))), Math.max(0, Math.floor(offset))],
    );
    return rows.map(toTopicRow);
  },

  async fetchTopic(topicId) {
    if (!Number.isSafeInteger(topicId) || topicId <= 0) return null;
    const { table } = access();
    const rows = await run(`${topicSelect(table)} WHERE t.id_topic = ? LIMIT 1`, [topicId]);
    return rows.length ? toTopicRow(rows[0]) : null;
  },

  async fetchPosts(topicId, boardId, offset, limit): Promise<PostRow[]> {
    const { table } = access();
    const rows = await run(
      `SELECT /*+ MAX_EXECUTION_TIME(${SERVER_MAX_MS}) */
              m.id_msg, m.id_member, m.poster_time, m.body,
              COALESCE(NULLIF(mem.real_name, ''), m.poster_name) AS author_name,
              mem.avatar
         FROM ${table("messages")} m
         LEFT JOIN ${table("members")} mem ON mem.id_member = m.id_member AND m.id_member > 0
        WHERE m.id_topic = ? AND m.id_board = ? AND m.approved = 1
        ORDER BY m.id_msg ASC
        LIMIT ? OFFSET ?`,
      [topicId, boardId, Math.max(1, Math.min(100, Math.floor(limit))), Math.max(0, Math.floor(offset))],
    );
    return rows.map((r) => ({
      msgId: num(r.id_msg),
      memberId: num(r.id_member),
      authorName: str(r.author_name),
      avatar: r.avatar == null ? null : str(r.avatar),
      postedAt: num(r.poster_time),
      body: str(r.body),
    }));
  },
});
