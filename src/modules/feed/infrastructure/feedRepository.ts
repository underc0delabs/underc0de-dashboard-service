import { QueryTypes, Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import type { Cursor } from "../core/domain/cursor.js";
import type { PreviewMeta } from "../core/linkPreview/htmlMeta.js";
import type { LinkPreviewStore, StoredPreview } from "../core/linkPreview/linkPreviewService.js";
import type { CachedPreviewImage, PreviewImageStore } from "../core/linkPreview/previewImage.js";
import type { DiscardedUpload, UploadsCleanupStore } from "../core/images/uploadsCleanup.js";
import { mentionHandle } from "../core/domain/text.js";

/** Handle de mención en SQL: igual que mentionHandle() (ver core/domain/text.ts). */
const HANDLE_SQL = (col: string) => `lower(regexp_replace(btrim(${col}), '[[:space:]]+', '_', 'g'))`;

/**
 * SQL del feed. Postgres 9.2: sin ON CONFLICT, FILTER, LATERAL, JSONB ni SKIP LOCKED.
 * Todo con replacements (nunca se concatena texto del usuario en el SQL).
 */
export type PostRow = {
  id: number;
  authorUserId: number;
  body: string;
  imageUploadIds: number[];
  linkPreviewId: number | null;
  sharedPostId: number | null;
  status: string;
  profilePinnedAt: Date | null;
  globalPinnedAt: Date | null;
  editedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  commentCount: number;
  shareCount: number;
  authorActive: boolean;
};

export type CommentRow = {
  id: number;
  postId: number;
  authorUserId: number;
  parentCommentId: number | null;
  body: string;
  status: string;
  editedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  authorActive: boolean;
};

export type UserLite = {
  id: number;
  username: string;
  name: string | null;
  lastname: string | null;
  avatar: string | null;
  is_pro: boolean | null;
  status: boolean;
};

export type UploadRow = {
  id: number;
  userId: number;
  url: string;
  width: number;
  height: number;
  imgurDeleteHash: string | null;
  postId: number | null;
  /** Comentario o respuesta que la usa (una imagen por comentario). Nunca a la vez que postId. */
  commentId?: number | null;
  /** En cola para borrarse (job feedUploadsCleanup): ya no se puede publicar. */
  discardedAt?: Date | null;
};

export type ReportRow = {
  id: number;
  reporterUserId: number;
  targetType: string;
  targetId: number;
  reason: string;
  note: string | null;
  status: string;
  resolvedBy: number | null;
  resolvedAt: Date | null;
  createdAt: Date;
};

export type BanRow = {
  id: number;
  userId: number;
  until: Date | null;
  reason: string;
  createdBy: number | null;
  createdAt: Date;
  liftedAt: Date | null;
};

type Tx = Transaction | undefined;

const select = <T>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Tx): Promise<T[]> =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction }) as unknown as Promise<T[]>;

const toDate = (v: unknown): Date | null => (v == null ? null : v instanceof Date ? v : new Date(String(v)));

const parseIdList = (raw: unknown): number[] => {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((n) => Number.isSafeInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
};

const POST_COLUMNS = `p.id, p."authorUserId", p.body, p."imageUploadIds", p."linkPreviewId", p."sharedPostId",
  p.status, p."profilePinnedAt", p."globalPinnedAt", p."editedAt", p."createdAt", p."updatedAt",
  p."commentCount", p."shareCount", u.status AS "authorActive"`;

const toPost = (r: any): PostRow => ({
  id: Number(r.id),
  authorUserId: Number(r.authorUserId),
  body: r.body ?? "",
  imageUploadIds: parseIdList(r.imageUploadIds),
  linkPreviewId: r.linkPreviewId == null ? null : Number(r.linkPreviewId),
  sharedPostId: r.sharedPostId == null ? null : Number(r.sharedPostId),
  status: r.status,
  profilePinnedAt: toDate(r.profilePinnedAt),
  globalPinnedAt: toDate(r.globalPinnedAt),
  editedAt: toDate(r.editedAt),
  createdAt: toDate(r.createdAt) as Date,
  updatedAt: toDate(r.updatedAt) as Date,
  commentCount: Number(r.commentCount ?? 0),
  shareCount: Number(r.shareCount ?? 0),
  authorActive: r.authorActive === true,
});

const COMMENT_COLUMNS = `c.id, c."postId", c."authorUserId", c."parentCommentId", c.body, c.status, c."editedAt",
  c."createdAt", c."updatedAt", u.status AS "authorActive"`;

const toComment = (r: any): CommentRow => ({
  id: Number(r.id),
  postId: Number(r.postId),
  authorUserId: Number(r.authorUserId),
  parentCommentId: r.parentCommentId == null ? null : Number(r.parentCommentId),
  body: r.body ?? "",
  status: r.status,
  editedAt: toDate(r.editedAt),
  createdAt: toDate(r.createdAt) as Date,
  updatedAt: toDate(r.updatedAt) as Date,
  authorActive: r.authorActive === true,
});

const toUpload = (r: any): UploadRow => ({
  id: Number(r.id),
  userId: Number(r.userId),
  url: r.url,
  width: Number(r.width),
  height: Number(r.height),
  imgurDeleteHash: r.imgurDeleteHash ?? null,
  postId: r.postId == null ? null : Number(r.postId),
  commentId: r.commentId == null ? null : Number(r.commentId),
  discardedAt: toDate(r.discardedAt),
});

const toReport = (r: any): ReportRow => ({
  id: Number(r.id),
  reporterUserId: Number(r.reporterUserId),
  targetType: r.targetType,
  targetId: Number(r.targetId),
  reason: r.reason,
  note: r.note ?? null,
  status: r.status,
  resolvedBy: r.resolvedBy == null ? null : Number(r.resolvedBy),
  resolvedAt: toDate(r.resolvedAt),
  createdAt: toDate(r.createdAt) as Date,
});

const toBan = (r: any): BanRow => ({
  id: Number(r.id),
  userId: Number(r.userId),
  until: toDate(r.until),
  reason: r.reason ?? "",
  createdBy: r.createdBy == null ? null : Number(r.createdBy),
  createdAt: toDate(r.createdAt) as Date,
  liftedAt: toDate(r.liftedAt),
});

/** Condición "no hay bloqueo entre :viewerId y la columna dada" (en cualquier dirección). */
const notBlocked = (column: string) => `NOT EXISTS (
  SELECT 1 FROM "UserConnections" bc WHERE bc.status = 'blocked' AND (
    (bc."requesterId" = :viewerId AND bc."addresseeId" = ${column}) OR
    (bc."requesterId" = ${column} AND bc."addresseeId" = :viewerId)))`;

const isUniqueViolation = (error: any) =>
  error?.name === "SequelizeUniqueConstraintError" || error?.parent?.code === "23505" || error?.original?.code === "23505";

export type ListPostsQuery = {
  viewerId: number;
  mode: "all" | "friends" | "user" | "hashtag";
  userId?: number;
  tag?: string;
  cursor: Cursor | null;
  limit: number;
  excludeIds: number[];
};

export const FeedRepository = () => ({
  inTransaction<T>(fn: (t: Transaction) => Promise<T>): Promise<T> {
    return sequelize.transaction(fn);
  },

  // ---------- usuarios, vínculos, bloqueos, suspensiones ----------

  async isActiveUser(userId: number): Promise<boolean> {
    const rows = await select<any>(`SELECT 1 AS x FROM "Users" WHERE id = :id AND status = true LIMIT 1`, { id: userId });
    return rows.length > 0;
  },

  async hasForumLink(userId: number): Promise<boolean> {
    const rows = await select<any>(`SELECT 1 AS x FROM "ForumAccountLinks" WHERE "appUserId" = :id LIMIT 1`, { id: userId });
    return rows.length > 0;
  },

  async blockedUserIds(userId: number): Promise<Set<number>> {
    const rows = await select<any>(
      `SELECT "requesterId", "addresseeId" FROM "UserConnections"
        WHERE status = 'blocked' AND ("requesterId" = :id OR "addresseeId" = :id)`,
      { id: userId },
    );
    const out = new Set<number>();
    for (const r of rows) out.add(Number(r.requesterId) === userId ? Number(r.addresseeId) : Number(r.requesterId));
    return out;
  },

  async isBlockedBetween(a: number, b: number): Promise<boolean> {
    const rows = await select<any>(
      `SELECT 1 AS x FROM "UserConnections" WHERE status = 'blocked' AND
        (("requesterId" = :a AND "addresseeId" = :b) OR ("requesterId" = :b AND "addresseeId" = :a)) LIMIT 1`,
      { a, b },
    );
    return rows.length > 0;
  },

  async findUsers(ids: number[]): Promise<Map<number, UserLite>> {
    const unique = [...new Set(ids)].filter((n) => Number.isSafeInteger(n) && n > 0);
    const out = new Map<number, UserLite>();
    if (!unique.length) return out;
    const rows = await select<any>(
      `SELECT id, username, name, lastname, avatar, is_pro, status FROM "Users" WHERE id IN (:ids)`,
      { ids: unique },
    );
    for (const r of rows) out.set(Number(r.id), { ...r, id: Number(r.id), status: r.status === true });
    return out;
  },

  /** Usuarios activos cuyo username o handle (sin espacios) coincide, en minúsculas. */
  async findActiveUsersByLowerUsernames(names: string[]): Promise<Array<{ userId: number; username: string }>> {
    if (!names.length) return [];
    const rows = await select<any>(
      `SELECT id, username FROM "Users" WHERE status = true
        AND (lower(username) IN (:names) OR ${HANDLE_SQL("username")} IN (:names)) LIMIT 100`,
      { names },
    );
    return rows.map((r) => ({ userId: Number(r.id), username: String(r.username) }));
  },

  /**
   * Autocompletado de menciones: prefijo del username, del handle, del nombre, del apellido
   * o de "nombre apellido". Primero los que coinciden por usuario. Solo datos públicos.
   */
  async searchUsersByPrefix(viewerId: number, prefixLike: string, limit: number): Promise<UserLite[]> {
    const like = (expr: string) => `${expr} LIKE :prefix ESCAPE '\\'`;
    const byUser = `(${like("lower(u.username)")} OR ${like(HANDLE_SQL("u.username"))})`;
    const fullName = `lower(btrim(coalesce(u.name, '') || ' ' || coalesce(u.lastname, '')))`;
    const rows = await select<any>(
      `SELECT u.id, u.username, u.name, u.lastname, u.avatar, u.is_pro, u.status FROM "Users" u
        WHERE u.status = true AND u.id <> :viewerId
          AND (${byUser} OR ${like("lower(btrim(u.name))")} OR ${like("lower(btrim(u.lastname))")} OR ${like(fullName)})
          AND ${notBlocked("u.id")}
        ORDER BY CASE WHEN ${byUser} THEN 0 ELSE 1 END, lower(u.username) ASC LIMIT :limit`,
      { viewerId, prefix: `${prefixLike}%`, limit },
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), status: true }));
  },

  async activeBan(userId: number, now: Date): Promise<BanRow | null> {
    const rows = await select<any>(
      `SELECT * FROM "FeedBans" WHERE "userId" = :id AND "liftedAt" IS NULL AND ("until" IS NULL OR "until" > :now)
        ORDER BY ("until" IS NULL) DESC, "until" DESC LIMIT 1`,
      { id: userId, now },
    );
    return rows.length ? toBan(rows[0]) : null;
  },

  async listBans(includeLifted: boolean, now: Date): Promise<BanRow[]> {
    const rows = await select<any>(
      `SELECT * FROM "FeedBans" ${
        includeLifted ? "" : `WHERE "liftedAt" IS NULL AND ("until" IS NULL OR "until" > :now)`
      } ORDER BY "createdAt" DESC, id DESC LIMIT 500`,
      { now },
    );
    return rows.map(toBan);
  },

  async findBan(id: number): Promise<BanRow | null> {
    const rows = await select<any>(`SELECT * FROM "FeedBans" WHERE id = :id`, { id });
    return rows.length ? toBan(rows[0]) : null;
  },

  async createBan(input: { userId: number; until: Date | null; reason: string; createdBy: number | null; now: Date }, t: Tx): Promise<BanRow> {
    // Una suspensión nueva reemplaza a las vigentes.
    await select<any>(
      `UPDATE "FeedBans" SET "liftedAt" = :now WHERE "userId" = :userId AND "liftedAt" IS NULL RETURNING id`,
      { userId: input.userId, now: input.now },
      t,
    );
    const rows = await select<any>(
      `INSERT INTO "FeedBans" ("userId", "until", reason, "createdBy", "createdAt", "liftedAt")
        VALUES (:userId, :until, :reason, :createdBy, :now, NULL) RETURNING *`,
      { userId: input.userId, until: input.until, reason: input.reason, createdBy: input.createdBy, now: input.now },
      t,
    );
    return toBan(rows[0]);
  },

  async liftBan(id: number, now: Date, t: Tx): Promise<BanRow | null> {
    const rows = await select<any>(
      `UPDATE "FeedBans" SET "liftedAt" = :now WHERE id = :id AND "liftedAt" IS NULL RETURNING *`,
      { id, now },
      t,
    );
    return rows.length ? toBan(rows[0]) : null;
  },

  // ---------- publicaciones ----------

  async findPost(id: number, t?: Tx, forUpdate = false): Promise<PostRow | null> {
    const rows = await select<any>(
      `SELECT ${POST_COLUMNS} FROM "FeedPosts" p JOIN "Users" u ON u.id = p."authorUserId"
        WHERE p.id = :id ${forUpdate ? 'FOR UPDATE OF p' : ""}`,
      { id },
      t,
    );
    return rows.length ? toPost(rows[0]) : null;
  },

  async findPosts(ids: number[]): Promise<Map<number, PostRow>> {
    const out = new Map<number, PostRow>();
    const unique = [...new Set(ids)];
    if (!unique.length) return out;
    const rows = await select<any>(
      `SELECT ${POST_COLUMNS} FROM "FeedPosts" p JOIN "Users" u ON u.id = p."authorUserId" WHERE p.id IN (:ids)`,
      { ids: unique },
    );
    for (const r of rows) {
      const p = toPost(r);
      out.set(p.id, p);
    }
    return out;
  },

  /** Lista para usuarios comunes: solo visible, autor activo y sin bloqueo con quien mira. */
  async listVisiblePosts(q: ListPostsQuery): Promise<PostRow[]> {
    const where: string[] = [`p.status = 'visible'`, `u.status = true`, notBlocked(`p."authorUserId"`)];
    const repl: Record<string, unknown> = { viewerId: q.viewerId, limit: q.limit + 1 };
    let join = "";
    if (q.mode === "friends") {
      where.push(`(p."authorUserId" = :viewerId OR EXISTS (
        SELECT 1 FROM "UserConnections" fc WHERE fc.status = 'accepted' AND (
          (fc."requesterId" = :viewerId AND fc."addresseeId" = p."authorUserId") OR
          (fc."requesterId" = p."authorUserId" AND fc."addresseeId" = :viewerId))))`);
    } else if (q.mode === "user") {
      where.push(`p."authorUserId" = :userId`);
      repl.userId = q.userId;
    } else if (q.mode === "hashtag") {
      join = `JOIN "FeedHashtags" h ON h."postId" = p.id AND h.tag = :tag`;
      repl.tag = q.tag;
    }
    if (q.cursor) {
      where.push(`(p."createdAt" < :cursorAt OR (p."createdAt" = :cursorAt AND p.id < :cursorId))`);
      repl.cursorAt = q.cursor.createdAt;
      repl.cursorId = q.cursor.id;
    }
    if (q.excludeIds.length) {
      where.push(`p.id NOT IN (:excludeIds)`);
      repl.excludeIds = q.excludeIds;
    }
    const rows = await select<any>(
      `SELECT ${POST_COLUMNS} FROM "FeedPosts" p JOIN "Users" u ON u.id = p."authorUserId" ${join}
        WHERE ${where.join(" AND ")}
        ORDER BY p."createdAt" DESC, p.id DESC LIMIT :limit`,
      repl,
    );
    return rows.map(toPost);
  },

  /** Panel: todo, incluido lo oculto y lo borrado, con filtros. */
  async adminListPosts(q: { cursor: Cursor | null; limit: number; qLike: string | null; userId: number | null; status: string | null }): Promise<PostRow[]> {
    const where: string[] = ["1 = 1"];
    const repl: Record<string, unknown> = { limit: q.limit + 1 };
    if (q.qLike) {
      where.push(`lower(p.body) LIKE :qLike ESCAPE '\\'`);
      repl.qLike = `%${q.qLike}%`;
    }
    if (q.userId) {
      where.push(`p."authorUserId" = :userId`);
      repl.userId = q.userId;
    }
    if (q.status) {
      where.push(`p.status = :status`);
      repl.status = q.status;
    }
    if (q.cursor) {
      where.push(`(p."createdAt" < :cursorAt OR (p."createdAt" = :cursorAt AND p.id < :cursorId))`);
      repl.cursorAt = q.cursor.createdAt;
      repl.cursorId = q.cursor.id;
    }
    const rows = await select<any>(
      `SELECT ${POST_COLUMNS} FROM "FeedPosts" p JOIN "Users" u ON u.id = p."authorUserId"
        WHERE ${where.join(" AND ")} ORDER BY p."createdAt" DESC, p.id DESC LIMIT :limit`,
      repl,
    );
    return rows.map(toPost);
  },

  async findGlobalPinned(): Promise<PostRow | null> {
    const rows = await select<any>(
      `SELECT ${POST_COLUMNS} FROM "FeedPosts" p JOIN "Users" u ON u.id = p."authorUserId"
        WHERE p."globalPinnedAt" IS NOT NULL ORDER BY p."globalPinnedAt" DESC LIMIT 1`,
    );
    return rows.length ? toPost(rows[0]) : null;
  },

  async findProfilePinned(userId: number): Promise<PostRow | null> {
    const rows = await select<any>(
      `SELECT ${POST_COLUMNS} FROM "FeedPosts" p JOIN "Users" u ON u.id = p."authorUserId"
        WHERE p."authorUserId" = :userId AND p."profilePinnedAt" IS NOT NULL ORDER BY p."profilePinnedAt" DESC LIMIT 1`,
      { userId },
    );
    return rows.length ? toPost(rows[0]) : null;
  },

  async insertPost(
    input: { authorUserId: number; body: string; uploadIds: number[]; linkPreviewId: number | null; sharedPostId: number | null; now: Date },
    t: Tx,
  ): Promise<number> {
    const rows = await select<any>(
      `INSERT INTO "FeedPosts" ("authorUserId", body, "imageUploadIds", "linkPreviewId", "sharedPostId", status,
          "commentCount", "shareCount", "createdAt", "updatedAt")
        VALUES (:authorUserId, :body, :images, :linkPreviewId, :sharedPostId, 'visible', 0, 0, :now, :now) RETURNING id`,
      { ...input, images: JSON.stringify(input.uploadIds) },
      t,
    );
    return Number(rows[0].id);
  },

  async updatePostContent(id: number, input: { body: string; uploadIds: number[]; linkPreviewId: number | null; now: Date }, t: Tx) {
    await select<any>(
      `UPDATE "FeedPosts" SET body = :body, "imageUploadIds" = :images, "linkPreviewId" = :linkPreviewId,
          "editedAt" = :now, "updatedAt" = :now WHERE id = :id RETURNING id`,
      { id, body: input.body, images: JSON.stringify(input.uploadIds), linkPreviewId: input.linkPreviewId, now: input.now },
      t,
    );
  },

  /** Cambia el estado; al salir de visible se sueltan las fijadas. Devuelve si cambió algo. */
  async setPostStatus(id: number, status: string, now: Date, t: Tx, onlyIfStatus?: string): Promise<boolean> {
    const unpin = status === "visible" ? "" : `, "profilePinnedAt" = NULL, "globalPinnedAt" = NULL`;
    const rows = await select<any>(
      `UPDATE "FeedPosts" SET status = :status, "updatedAt" = :now ${unpin}
        WHERE id = :id ${onlyIfStatus ? "AND status = :onlyIfStatus" : ""} RETURNING id`,
      { id, status, now, onlyIfStatus },
      t,
    );
    return rows.length > 0;
  },

  async recomputeShareCount(postId: number, t: Tx) {
    await select<any>(
      `UPDATE "FeedPosts" SET "shareCount" = (SELECT COUNT(*) FROM "FeedPosts" s WHERE s."sharedPostId" = :id AND s.status = 'visible')
        WHERE id = :id RETURNING id`,
      { id: postId },
      t,
    );
  },

  async recomputeCommentCount(postId: number, t: Tx) {
    await select<any>(
      `UPDATE "FeedPosts" SET "commentCount" = (SELECT COUNT(*) FROM "FeedComments" c WHERE c."postId" = :id AND c.status = 'visible')
        WHERE id = :id RETURNING id`,
      { id: postId },
      t,
    );
  },

  /** Bloqueo transaccional (pg_advisory_xact_lock, 9.1+) para las reglas "una sola fijada". */
  async lockPins(t: Transaction, userId: number | null) {
    if (userId === null) await select<any>(`SELECT pg_advisory_xact_lock(727001) AS x`, {}, t);
    else await select<any>(`SELECT pg_advisory_xact_lock(727002, :userId) AS x`, { userId }, t);
  },

  async setProfilePin(userId: number, postId: number | null, now: Date, t: Transaction) {
    await select<any>(
      `UPDATE "FeedPosts" SET "profilePinnedAt" = NULL WHERE "authorUserId" = :userId AND "profilePinnedAt" IS NOT NULL RETURNING id`,
      { userId },
      t,
    );
    if (postId !== null) {
      await select<any>(
        `UPDATE "FeedPosts" SET "profilePinnedAt" = :now WHERE id = :postId AND "authorUserId" = :userId RETURNING id`,
        { userId, postId, now },
        t,
      );
    }
  },

  async clearProfilePin(userId: number, postId: number, t: Tx) {
    await select<any>(
      `UPDATE "FeedPosts" SET "profilePinnedAt" = NULL WHERE id = :postId AND "authorUserId" = :userId RETURNING id`,
      { userId, postId },
      t,
    );
  },

  async setGlobalPin(postId: number | null, now: Date, t: Transaction) {
    await select<any>(`UPDATE "FeedPosts" SET "globalPinnedAt" = NULL WHERE "globalPinnedAt" IS NOT NULL RETURNING id`, {}, t);
    if (postId !== null) {
      await select<any>(`UPDATE "FeedPosts" SET "globalPinnedAt" = :now WHERE id = :postId RETURNING id`, { postId, now }, t);
    }
  },

  async clearGlobalPin(postId: number, t: Tx) {
    await select<any>(`UPDATE "FeedPosts" SET "globalPinnedAt" = NULL WHERE id = :postId RETURNING id`, { postId }, t);
  },

  // ---------- imágenes ----------

  async insertUpload(input: { userId: number; url: string; width: number; height: number; deleteHash: string; now: Date }): Promise<number> {
    const rows = await select<any>(
      `INSERT INTO "FeedUploads" ("userId", url, width, height, "imgurDeleteHash", "postId", "createdAt")
        VALUES (:userId, :url, :width, :height, :deleteHash, NULL, :now) RETURNING id`,
      input,
    );
    return Number(rows[0].id);
  },

  async findUploads(ids: number[], t?: Tx): Promise<UploadRow[]> {
    if (!ids.length) return [];
    const rows = await select<any>(
      `SELECT id, "userId", url, width, height, "imgurDeleteHash", "postId", "commentId", "discardedAt" FROM "FeedUploads" WHERE id IN (:ids)`,
      { ids },
      t,
    );
    return rows.map(toUpload);
  },

  /** Imagen (vigente) de cada comentario: commentId → upload. */
  async uploadsForComments(commentIds: number[], t?: Tx): Promise<Map<number, UploadRow>> {
    const out = new Map<number, UploadRow>();
    const unique = [...new Set(commentIds)];
    if (!unique.length) return out;
    const rows = await select<any>(
      `SELECT id, "userId", url, width, height, "imgurDeleteHash", "postId", "commentId", "discardedAt" FROM "FeedUploads"
        WHERE "commentId" IN (:ids) AND "discardedAt" IS NULL ORDER BY id ASC`,
      { ids: unique },
      t,
    );
    for (const r of rows) {
      const u = toUpload(r);
      if (u.commentId != null && !out.has(u.commentId)) out.set(u.commentId, u);
    }
    return out;
  },

  /**
   * Asigna UN upload a un comentario SOLO si es del usuario, no lo usa ninguna publicación
   * ni otro comentario y no está en cola de borrado. Atómico: dos pedidos con el mismo
   * upload no pueden ganar los dos (el segundo UPDATE reevalúa el WHERE y no toca nada).
   */
  async claimCommentUpload(uploadId: number, userId: number, commentId: number, t: Tx): Promise<boolean> {
    const rows = await select<any>(
      `UPDATE "FeedUploads" SET "commentId" = :commentId
        WHERE id = :uploadId AND "userId" = :userId AND "postId" IS NULL AND "commentId" IS NULL
          AND "discardedAt" IS NULL RETURNING id`,
      { uploadId, userId, commentId },
      t,
    );
    return rows.length === 1;
  },

  /** Suelta la imagen de un comentario (borrado o moderado) y la deja en cola para Imgur. */
  async detachCommentUploads(commentId: number, t: Tx): Promise<UploadRow[]> {
    const rows = await select<any>(
      `UPDATE "FeedUploads" SET "commentId" = NULL, "discardedAt" = NOW()
        WHERE "commentId" = :commentId AND "discardedAt" IS NULL
        RETURNING id, "userId", url, width, height, "imgurDeleteHash", "postId", "commentId", "discardedAt"`,
      { commentId },
      t,
    );
    return rows.map(toUpload);
  },

  async uploadsOfPost(postId: number): Promise<UploadRow[]> {
    const rows = await select<any>(`SELECT id FROM "FeedUploads" WHERE "postId" = :postId`, { postId });
    return this.findUploads(rows.map((r) => Number(r.id)));
  },

  /**
   * Asigna uploads a la publicación SOLO si son del usuario y están libres (o ya eran de
   * esta publicación) y no los usa un comentario. Devuelve cuántos quedaron asignados: si no son todos, se aborta.
   */
  async claimUploads(ids: number[], userId: number, postId: number, t: Tx): Promise<number> {
    if (!ids.length) return 0;
    const rows = await select<any>(
      `UPDATE "FeedUploads" SET "postId" = :postId
        WHERE id IN (:ids) AND "userId" = :userId AND ("postId" IS NULL OR "postId" = :postId)
          AND "commentId" IS NULL AND "discardedAt" IS NULL RETURNING id`,
      { ids, userId, postId },
      t,
    );
    return rows.length;
  },

  /**
   * Desengancha de la publicación los uploads que ya no usa y los devuelve (para borrarlos
   * de Imgur). La fila NO se borra: queda marcada (discardedAt) y, si el borrado inmediato
   * de Imgur falla, el job feedUploadsCleanup lo reintenta; antes se perdía el deleteHash.
   */
  async detachUploads(postId: number, keepIds: number[], t: Tx): Promise<UploadRow[]> {
    const rows = await select<any>(
      `SELECT id FROM "FeedUploads" WHERE "postId" = :postId ${keepIds.length ? "AND id NOT IN (:keepIds)" : ""}`,
      { postId, keepIds },
      t,
    );
    const ids = rows.map((r) => Number(r.id));
    if (!ids.length) return [];
    const uploads = await this.findUploads(ids, t);
    await select<any>(
      `UPDATE "FeedUploads" SET "postId" = NULL, "discardedAt" = NOW() WHERE id IN (:ids) RETURNING id`,
      { ids },
      t,
    );
    return uploads;
  },

  async clearDeleteHash(uploadId: number) {
    await select<any>(`UPDATE "FeedUploads" SET "imgurDeleteHash" = NULL WHERE id = :id RETURNING id`, { id: uploadId });
  },

  // ---------- vistas previas ----------

  async findPreviews(ids: number[]): Promise<Map<number, StoredPreview>> {
    const out = new Map<number, StoredPreview>();
    if (!ids.length) return out;
    const rows = await select<any>(`SELECT * FROM "FeedLinkPreviews" WHERE id IN (:ids)`, { ids: [...new Set(ids)] });
    for (const r of rows) out.set(Number(r.id), toPreview(r));
    return out;
  },

  // ---------- hashtags y menciones ----------

  async replaceHashtags(postId: number, tags: string[], t: Tx) {
    await select<any>(`DELETE FROM "FeedHashtags" WHERE "postId" = :postId RETURNING id`, { postId }, t);
    for (const tag of tags) {
      await select<any>(`INSERT INTO "FeedHashtags" ("postId", tag) VALUES (:postId, :tag) RETURNING id`, { postId, tag }, t);
    }
  },

  /** Reemplaza las menciones de una publicación o comentario; devuelve las que había antes. */
  async replaceMentions(target: { postId?: number; commentId?: number }, userIds: number[], now: Date, t: Tx): Promise<number[]> {
    const col = target.postId ? `"postId"` : `"commentId"`;
    const id = target.postId ?? target.commentId;
    const prev = await select<any>(`SELECT "mentionedUserId" FROM "FeedMentions" WHERE ${col} = :id`, { id }, t);
    await select<any>(`DELETE FROM "FeedMentions" WHERE ${col} = :id RETURNING id`, { id }, t);
    for (const userId of userIds) {
      await select<any>(
        `INSERT INTO "FeedMentions" ("postId", "commentId", "mentionedUserId", "createdAt")
          VALUES (:postId, :commentId, :userId, :now) RETURNING id`,
        { postId: target.postId ?? null, commentId: target.commentId ?? null, userId, now },
        t,
      );
    }
    return prev.map((r) => Number(r.mentionedUserId));
  },

  async mentionsFor(kind: "post" | "comment", ids: number[]): Promise<Map<number, Array<{ userId: number; username: string }>>> {
    const out = new Map<number, Array<{ userId: number; username: string }>>();
    if (!ids.length) return out;
    const col = kind === "post" ? `"postId"` : `"commentId"`;
    const rows = await select<any>(
      `SELECT m.${col} AS "targetId", u.id, u.username FROM "FeedMentions" m JOIN "Users" u ON u.id = m."mentionedUserId"
        WHERE m.${col} IN (:ids) AND u.status = true ORDER BY m.id ASC`,
      { ids },
    );
    for (const r of rows) {
      const key = Number(r.targetId);
      const list = out.get(key) ?? [];
      // Se devuelve el handle: es lo que quedó escrito en el texto ("@Enzo_aosa") y lo que la
      // app (también la 4.1.0) busca para pintar el link.
      list.push({ userId: Number(r.id), username: mentionHandle(String(r.username)) });
      out.set(key, list);
    }
    return out;
  },

  // ---------- reacciones ----------

  async reactionCounts(postIds: number[]): Promise<Map<number, Record<string, number>>> {
    const out = new Map<number, Record<string, number>>();
    if (!postIds.length) return out;
    const rows = await select<any>(
      `SELECT "postId", reaction, COUNT(*) AS n FROM "FeedReactions" WHERE "postId" IN (:ids) GROUP BY "postId", reaction`,
      { ids: postIds },
    );
    for (const r of rows) {
      const key = Number(r.postId);
      const counts = out.get(key) ?? {};
      counts[r.reaction] = Number(r.n);
      out.set(key, counts);
    }
    return out;
  },

  async myReactions(postIds: number[], userId: number): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    if (!postIds.length) return out;
    const rows = await select<any>(
      `SELECT "postId", reaction FROM "FeedReactions" WHERE "postId" IN (:ids) AND "userId" = :userId`,
      { ids: postIds, userId },
    );
    for (const r of rows) out.set(Number(r.postId), r.reaction);
    return out;
  },

  /**
   * Quién reaccionó (lo más reciente primero, cursor descendente). Solo cuentas activas y
   * sin bloqueo con quien mira. Devuelve limit + 1 filas para paginar.
   */
  async listReactors(q: {
    viewerId: number;
    postId: number;
    reaction: string | null;
    cursor: Cursor | null;
    limit: number;
  }): Promise<Array<{ id: number; userId: number; reaction: string; createdAt: Date }>> {
    const where = [`r."postId" = :postId`, `u.status = true`, notBlocked(`r."userId"`)];
    const repl: Record<string, unknown> = { viewerId: q.viewerId, postId: q.postId, limit: q.limit + 1 };
    if (q.reaction) {
      where.push(`r.reaction = :reaction`);
      repl.reaction = q.reaction;
    }
    if (q.cursor) {
      where.push(`(r."createdAt" < :cursorAt OR (r."createdAt" = :cursorAt AND r.id < :cursorId))`);
      repl.cursorAt = q.cursor.createdAt;
      repl.cursorId = q.cursor.id;
    }
    const rows = await select<any>(
      `SELECT r.id, r."userId", r.reaction, r."createdAt" FROM "FeedReactions" r JOIN "Users" u ON u.id = r."userId"
        WHERE ${where.join(" AND ")} ORDER BY r."createdAt" DESC, r.id DESC LIMIT :limit`,
      repl,
    );
    return rows.map((r) => ({ id: Number(r.id), userId: Number(r.userId), reaction: String(r.reaction), createdAt: new Date(r.createdAt) }));
  },

  /** Una reacción por persona: select y luego insert o update; si salta el único, update. */
  async setReaction(postId: number, userId: number, reaction: string, now: Date): Promise<void> {
    const update = () =>
      select<any>(
        `UPDATE "FeedReactions" SET reaction = :reaction, "createdAt" = :now WHERE "postId" = :postId AND "userId" = :userId RETURNING id`,
        { postId, userId, reaction, now },
      );
    const existing = await select<any>(
      `SELECT id FROM "FeedReactions" WHERE "postId" = :postId AND "userId" = :userId`,
      { postId, userId },
    );
    if (existing.length) {
      await update();
      return;
    }
    try {
      await select<any>(
        `INSERT INTO "FeedReactions" ("postId", "userId", reaction, "createdAt") VALUES (:postId, :userId, :reaction, :now) RETURNING id`,
        { postId, userId, reaction, now },
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      await update();
    }
  },

  async deleteReaction(postId: number, userId: number) {
    await select<any>(`DELETE FROM "FeedReactions" WHERE "postId" = :postId AND "userId" = :userId RETURNING id`, { postId, userId });
  },

  // ---------- comentarios ----------

  async findComment(id: number, t?: Tx): Promise<CommentRow | null> {
    const rows = await select<any>(
      `SELECT ${COMMENT_COLUMNS} FROM "FeedComments" c JOIN "Users" u ON u.id = c."authorUserId" WHERE c.id = :id`,
      { id },
      t,
    );
    return rows.length ? toComment(rows[0]) : null;
  },

  async findComments(ids: number[]): Promise<Map<number, CommentRow>> {
    const out = new Map<number, CommentRow>();
    if (!ids.length) return out;
    const rows = await select<any>(
      `SELECT ${COMMENT_COLUMNS} FROM "FeedComments" c JOIN "Users" u ON u.id = c."authorUserId" WHERE c.id IN (:ids)`,
      { ids: [...new Set(ids)] },
    );
    for (const r of rows) out.set(Number(r.id), toComment(r));
    return out;
  },

  async insertComment(input: { postId: number; authorUserId: number; parentCommentId: number | null; body: string; now: Date }, t: Tx): Promise<number> {
    const rows = await select<any>(
      `INSERT INTO "FeedComments" ("postId", "authorUserId", "parentCommentId", body, status, "createdAt", "updatedAt")
        VALUES (:postId, :authorUserId, :parentCommentId, :body, 'visible', :now, :now) RETURNING id`,
      input,
      t,
    );
    return Number(rows[0].id);
  },

  async updateCommentBody(id: number, body: string, now: Date, t: Tx) {
    await select<any>(
      `UPDATE "FeedComments" SET body = :body, "editedAt" = :now, "updatedAt" = :now WHERE id = :id RETURNING id`,
      { id, body, now },
      t,
    );
  },

  async setCommentStatus(id: number, status: string, now: Date, t: Tx, onlyIfStatus?: string): Promise<boolean> {
    const rows = await select<any>(
      `UPDATE "FeedComments" SET status = :status, "updatedAt" = :now WHERE id = :id ${onlyIfStatus ? "AND status = :onlyIfStatus" : ""} RETURNING id`,
      { id, status, now, onlyIfStatus },
      t,
    );
    return rows.length > 0;
  },

  /** Comentarios visibles para quien mira (de primer nivel o respuestas de uno), del más viejo al más nuevo. */
  async listVisibleComments(q: { viewerId: number; postId?: number; parentCommentId?: number; cursor: Cursor | null; limit: number }): Promise<CommentRow[]> {
    const where = [`c.status = 'visible'`, `u.status = true`, notBlocked(`c."authorUserId"`)];
    const repl: Record<string, unknown> = { viewerId: q.viewerId, limit: q.limit + 1 };
    if (q.parentCommentId) {
      where.push(`c."parentCommentId" = :parentId`);
      repl.parentId = q.parentCommentId;
    } else {
      where.push(`c."postId" = :postId AND c."parentCommentId" IS NULL`);
      repl.postId = q.postId;
    }
    if (q.cursor) {
      where.push(`(c."createdAt" > :cursorAt OR (c."createdAt" = :cursorAt AND c.id > :cursorId))`);
      repl.cursorAt = q.cursor.createdAt;
      repl.cursorId = q.cursor.id;
    }
    const rows = await select<any>(
      `SELECT ${COMMENT_COLUMNS} FROM "FeedComments" c JOIN "Users" u ON u.id = c."authorUserId"
        WHERE ${where.join(" AND ")} ORDER BY c."createdAt" ASC, c.id ASC LIMIT :limit`,
      repl,
    );
    return rows.map(toComment);
  },

  /** Primeras N respuestas visibles de cada comentario y el total (funciones de ventana: 8.4+). */
  async repliesPreview(viewerId: number, parentIds: number[], perParent: number): Promise<{ replies: CommentRow[]; counts: Map<number, number> }> {
    const counts = new Map<number, number>();
    if (!parentIds.length) return { replies: [], counts };
    const visible = `c.status = 'visible' AND u.status = true AND ${notBlocked(`c."authorUserId"`)}`;
    const rows = await select<any>(
      `SELECT * FROM (
          SELECT ${COMMENT_COLUMNS}, ROW_NUMBER() OVER (PARTITION BY c."parentCommentId" ORDER BY c."createdAt" ASC, c.id ASC) AS rn
            FROM "FeedComments" c JOIN "Users" u ON u.id = c."authorUserId"
           WHERE c."parentCommentId" IN (:ids) AND ${visible}) x
        WHERE x.rn <= :perParent ORDER BY x."createdAt" ASC, x.id ASC`,
      { viewerId, ids: parentIds, perParent },
    );
    const countRows = await select<any>(
      `SELECT c."parentCommentId" AS pid, COUNT(*) AS n FROM "FeedComments" c JOIN "Users" u ON u.id = c."authorUserId"
        WHERE c."parentCommentId" IN (:ids) AND ${visible} GROUP BY c."parentCommentId"`,
      { viewerId, ids: parentIds },
    );
    for (const r of countRows) counts.set(Number(r.pid), Number(r.n));
    return { replies: rows.map(toComment), counts };
  },

  // ---------- reportes ----------

  async findReport(id: number): Promise<ReportRow | null> {
    const rows = await select<any>(`SELECT * FROM "FeedReports" WHERE id = :id`, { id });
    return rows.length ? toReport(rows[0]) : null;
  },

  /** true si se creó; false si ese usuario ya había reportado ese contenido. */
  async insertReport(input: { reporterUserId: number; targetType: string; targetId: number; reason: string; note: string | null; now: Date }): Promise<boolean> {
    const existing = await select<any>(
      `SELECT id FROM "FeedReports" WHERE "reporterUserId" = :reporterUserId AND "targetType" = :targetType AND "targetId" = :targetId`,
      input,
    );
    if (existing.length) return false;
    try {
      await select<any>(
        `INSERT INTO "FeedReports" ("reporterUserId", "targetType", "targetId", reason, note, status, "createdAt")
          VALUES (:reporterUserId, :targetType, :targetId, :reason, :note, 'open', :now) RETURNING id`,
        input,
      );
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  },

  async countOpenReporters(targetType: string, targetId: number): Promise<number> {
    const rows = await select<any>(
      `SELECT COUNT(DISTINCT "reporterUserId") AS n FROM "FeedReports" WHERE "targetType" = :targetType AND "targetId" = :targetId AND status = 'open'`,
      { targetType, targetId },
    );
    return Number(rows[0]?.n ?? 0);
  },

  /** Cierra los reportes abiertos de un contenido (resolved o dismissed). Devuelve cuántos. */
  async closeReportsForTarget(targetType: string, targetId: number, status: "resolved" | "dismissed", adminId: number | null, now: Date, t: Tx): Promise<number> {
    const rows = await select<any>(
      `UPDATE "FeedReports" SET status = :status, "resolvedBy" = :adminId, "resolvedAt" = :now
        WHERE "targetType" = :targetType AND "targetId" = :targetId AND status = 'open' RETURNING id`,
      { targetType, targetId, status, adminId, now },
      t,
    );
    return rows.length;
  },

  async dismissReport(id: number, adminId: number | null, now: Date, t: Tx): Promise<boolean> {
    const rows = await select<any>(
      `UPDATE "FeedReports" SET status = 'dismissed', "resolvedBy" = :adminId, "resolvedAt" = :now WHERE id = :id AND status = 'open' RETURNING id`,
      { id, adminId, now },
      t,
    );
    return rows.length > 0;
  },

  /** Contenidos con reportes en ese estado, del reportado más recientemente al más viejo. */
  async reportedTargets(status: string, limit: number, offset: number): Promise<Array<{ targetType: string; targetId: number }>> {
    const rows = await select<any>(
      `SELECT "targetType", "targetId", MAX("createdAt") AS last FROM "FeedReports" WHERE status = :status
        GROUP BY "targetType", "targetId" ORDER BY last DESC LIMIT :limit OFFSET :offset`,
      { status, limit, offset },
    );
    return rows.map((r) => ({ targetType: r.targetType, targetId: Number(r.targetId) }));
  },

  /** Denuncias abiertas: contenidos distintos, total y las últimas `limit` (más nuevas primero). */
  async openReportsSummary(limit: number): Promise<{ openTargets: number; openReports: number; latest: ReportRow[] }> {
    const [c] = await select<any>(
      `SELECT COUNT(*) AS reports, COUNT(DISTINCT ("targetType" || ':' || "targetId")) AS targets FROM "FeedReports" WHERE status = 'open'`,
      {},
    );
    const rows = await select<any>(
      `SELECT * FROM "FeedReports" WHERE status = 'open' ORDER BY "createdAt" DESC, id DESC LIMIT :limit`,
      { limit },
    );
    return { openTargets: Number(c?.targets ?? 0), openReports: Number(c?.reports ?? 0), latest: rows.map(toReport) };
  },

  async reportsForTargets(status: string, targets: Array<{ targetType: string; targetId: number }>): Promise<ReportRow[]> {
    const postIds = targets.filter((x) => x.targetType === "post").map((x) => x.targetId);
    const commentIds = targets.filter((x) => x.targetType === "comment").map((x) => x.targetId);
    const parts: string[] = [];
    if (postIds.length) parts.push(`("targetType" = 'post' AND "targetId" IN (:postIds))`);
    if (commentIds.length) parts.push(`("targetType" = 'comment' AND "targetId" IN (:commentIds))`);
    if (!parts.length) return [];
    const rows = await select<any>(
      `SELECT * FROM "FeedReports" WHERE status = :status AND (${parts.join(" OR ")}) ORDER BY "createdAt" ASC, id ASC`,
      { status, postIds, commentIds },
    );
    return rows.map(toReport);
  },

  // ---------- auditoría ----------

  /** Misma tabla que la vinculación manual del foro (AdminMemberAudits). */
  async appendAudit(adminUserId: number, action: string, payload: Record<string, unknown>, t: Tx) {
    await select<any>(
      `INSERT INTO "AdminMemberAudits" ("internalMemberId", "adminUserId", action, "payloadJson", "createdAt")
        VALUES (NULL, :adminUserId, :action, :payload, :now) RETURNING id`,
      { adminUserId, action, payload: JSON.stringify(payload), now: new Date() },
      t,
    );
  },

  // ---------- moderadores del feed (usuarios de la app) ----------

  /** El rol se lee siempre de la base (FeedModerators), nunca del token ni de datos del usuario. */
  async isFeedModerator(userId: number, t?: Tx): Promise<boolean> {
    if (!Number.isSafeInteger(userId) || userId <= 0) return false;
    const rows = await select<any>(`SELECT 1 AS x FROM "FeedModerators" WHERE "appUserId" = :id LIMIT 1`, { id: userId }, t);
    return rows.length > 0;
  },

  async listFeedModerators(): Promise<ModeratorRow[]> {
    const rows = await select<any>(`SELECT * FROM "FeedModerators" ORDER BY "createdAt" ASC, id ASC LIMIT 500`);
    return rows.map(toModerator);
  },

  /** Alta idempotente (sin ON CONFLICT en PG 9.2: INSERT … WHERE NOT EXISTS + índice único). */
  async addFeedModerator(input: { userId: number; createdBy: number | null; now: Date }, t: Tx): Promise<boolean> {
    const rows = await select<any>(
      `INSERT INTO "FeedModerators" ("appUserId", "createdBy", "createdAt")
        SELECT :userId, :createdBy, :now WHERE NOT EXISTS (SELECT 1 FROM "FeedModerators" WHERE "appUserId" = :userId)
        RETURNING id`,
      { userId: input.userId, createdBy: input.createdBy, now: input.now },
      t,
    );
    return rows.length > 0;
  },

  async removeFeedModerator(userId: number, t: Tx): Promise<boolean> {
    const rows = await select<any>(`DELETE FROM "FeedModerators" WHERE "appUserId" = :userId RETURNING id`, { userId }, t);
    return rows.length > 0;
  },

  /** Exacto (sin comodines): el panel busca a quién nombrar moderador por su username. */
  async findUserIdByUsername(username: string): Promise<number | null> {
    const rows = await select<any>(`SELECT id FROM "Users" WHERE lower(username) = :name ORDER BY id ASC LIMIT 2`, {
      name: username.toLowerCase(),
    });
    return rows.length === 1 ? Number(rows[0].id) : null;
  },

  /** Auditoría de lo que hace un moderador desde la app (AdminMemberAudits exige un AdminUser). */
  async appendModerationLog(
    input: { moderatorUserId: number; action: string; targetType: "post" | "comment"; targetId: number; authorUserId: number; payload: Record<string, unknown>; now: Date },
    t: Tx,
  ) {
    await select<any>(
      `INSERT INTO "FeedModerationLogs" ("moderatorUserId", source, action, "targetType", "targetId", "authorUserId", "payloadJson", "createdAt")
        VALUES (:moderatorUserId, 'app', :action, :targetType, :targetId, :authorUserId, :payload, :now) RETURNING id`,
      { ...input, payload: JSON.stringify(input.payload) },
      t,
    );
  },

  async listModerationLog(limit: number, offset: number): Promise<ModerationLogRow[]> {
    const rows = await select<any>(`SELECT * FROM "FeedModerationLogs" ORDER BY "createdAt" DESC, id DESC LIMIT :limit OFFSET :offset`, { limit, offset });
    return rows.map((r) => ({
      id: Number(r.id),
      moderatorUserId: Number(r.moderatorUserId),
      source: String(r.source),
      action: String(r.action),
      targetType: String(r.targetType),
      targetId: Number(r.targetId),
      authorUserId: r.authorUserId === null ? null : Number(r.authorUserId),
      payload: typeof r.payloadJson === "string" ? safeJson(r.payloadJson) : (r.payloadJson ?? null),
      createdAt: toDate(r.createdAt) as Date,
    }));
  },
});

export type ModeratorRow = { id: number; userId: number; createdBy: number | null; createdAt: Date };

export type ModerationLogRow = {
  id: number;
  moderatorUserId: number;
  source: string;
  action: string;
  targetType: string;
  targetId: number;
  authorUserId: number | null;
  payload: unknown;
  createdAt: Date;
};

const toModerator = (r: any): ModeratorRow => ({
  id: Number(r.id),
  userId: Number(r.appUserId),
  createdBy: r.createdBy === null || r.createdBy === undefined ? null : Number(r.createdBy),
  createdAt: toDate(r.createdAt) as Date,
});

const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

const toPreview = (r: any): StoredPreview => ({
  id: Number(r.id),
  url: r.url,
  title: r.title ?? null,
  description: r.description ?? null,
  imageUrl: r.imageUrl ?? null,
  siteName: r.siteName ?? null,
  ok: r.ok === true,
  fetchedAt: toDate(r.fetchedAt) as Date,
});

/** Caché de vistas previas (FeedLinkPreviews), por urlHash único. */
export const FeedLinkPreviewStore = (): LinkPreviewStore => ({
  async findByHash(hash) {
    const rows = await select<any>(`SELECT * FROM "FeedLinkPreviews" WHERE "urlHash" = :hash`, { hash });
    return rows.length ? toPreview(rows[0]) : null;
  },
  async save(input: { url: string; hash: string; meta: PreviewMeta; ok: boolean; fetchedAt: Date }) {
    const repl = { ...input.meta, url: input.url, hash: input.hash, ok: input.ok, fetchedAt: input.fetchedAt };
    const update = async () => {
      const rows = await select<any>(
        `UPDATE "FeedLinkPreviews" SET url = :url, title = :title, description = :description, "imageUrl" = :imageUrl,
            "siteName" = :siteName, ok = :ok, "fetchedAt" = :fetchedAt WHERE "urlHash" = :hash RETURNING *`,
        repl,
      );
      return toPreview(rows[0]);
    };
    const existing = await select<any>(`SELECT id FROM "FeedLinkPreviews" WHERE "urlHash" = :hash`, { hash: input.hash });
    if (existing.length) return update();
    try {
      const rows = await select<any>(
        `INSERT INTO "FeedLinkPreviews" (url, "urlHash", title, description, "imageUrl", "siteName", "fetchedAt", ok)
          VALUES (:url, :hash, :title, :description, :imageUrl, :siteName, :fetchedAt, :ok) RETURNING *`,
        repl,
      );
      return toPreview(rows[0]);
    } catch (error) {
      if (isUniqueViolation(error)) return update();
      throw error;
    }
  },
});

/** Caché del og:image servido por el proxy (FeedPreviewImages, previewId único). */
export const FeedPreviewImageStore = (): PreviewImageStore => ({
  async findPreview(previewId) {
    const rows = await select<any>(`SELECT id, "imageUrl", ok FROM "FeedLinkPreviews" WHERE id = :id`, { id: previewId });
    if (!rows.length) return null;
    return { previewId: Number(rows[0].id), imageUrl: rows[0].imageUrl ?? null, ok: rows[0].ok === true };
  },
  async findCached(previewId) {
    const rows = await select<any>(
      `SELECT "previewId", ok, "contentType", bytes, "sourceUrl", "fetchedAt" FROM "FeedPreviewImages" WHERE "previewId" = :id`,
      { id: previewId },
    );
    if (!rows.length) return null;
    const r = rows[0];
    return {
      previewId: Number(r.previewId),
      ok: r.ok === true,
      contentType: r.contentType ?? null,
      bytes: Buffer.isBuffer(r.bytes) ? r.bytes : null,
      sourceUrl: r.sourceUrl ?? null,
      fetchedAt: toDate(r.fetchedAt) as Date,
    };
  },
  async saveCached(entry: CachedPreviewImage) {
    const repl = {
      previewId: entry.previewId,
      ok: entry.ok,
      contentType: entry.contentType,
      bytes: entry.bytes,
      sourceUrl: entry.sourceUrl,
      fetchedAt: entry.fetchedAt,
    };
    const update = () =>
      select<any>(
        `UPDATE "FeedPreviewImages" SET ok = :ok, "contentType" = :contentType, bytes = :bytes, "sourceUrl" = :sourceUrl,
            "fetchedAt" = :fetchedAt WHERE "previewId" = :previewId RETURNING id`,
        repl,
      );
    const updated = await update();
    if (updated.length) return;
    try {
      await select<any>(
        `INSERT INTO "FeedPreviewImages" ("previewId", ok, "contentType", bytes, "sourceUrl", "fetchedAt")
          VALUES (:previewId, :ok, :contentType, :bytes, :sourceUrl, :fetchedAt) RETURNING id`,
        repl,
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        await update();
        return;
      }
      throw error;
    }
  },
});

/** SQL del job de limpieza de imágenes (ver core/images/uploadsCleanup.ts). */
export const FeedUploadsCleanupStore = (): UploadsCleanupStore => ({
  async markDiscardable(cutoff: Date, now: Date, limit: number) {
    // Mismo criterio que isCleanupCandidate. El WHERE de afuera se vuelve a evaluar sobre
    // la versión vigente de cada fila: si una publicación o un comentario la tomó mientras
    // tanto, no se marca.
    const rows = await select<any>(
      `UPDATE "FeedUploads" SET "discardedAt" = :now, "postId" = NULL, "commentId" = NULL
        WHERE id IN (
            SELECT u.id FROM "FeedUploads" u
              LEFT JOIN "FeedPosts" p ON p.id = u."postId"
              LEFT JOIN "FeedComments" c ON c.id = u."commentId"
              LEFT JOIN "FeedPosts" cp ON cp.id = c."postId"
             WHERE u."discardedAt" IS NULL
               AND ((u."postId" IS NULL AND u."commentId" IS NULL AND u."createdAt" < :cutoff)
                 OR p.status = :deleted OR c.status = :deleted OR cp.status = :deleted)
             ORDER BY u.id
             LIMIT :limit)
          AND "discardedAt" IS NULL
          AND (("postId" IS NULL AND "commentId" IS NULL AND "createdAt" < :cutoff)
            OR "postId" IN (SELECT id FROM "FeedPosts" WHERE status = :deleted)
            OR "commentId" IN (SELECT c2.id FROM "FeedComments" c2 JOIN "FeedPosts" p2 ON p2.id = c2."postId"
                                WHERE c2.status = :deleted OR p2.status = :deleted))
        RETURNING id`,
      { now, cutoff, limit, deleted: "deleted" },
    );
    return rows.length;
  },
  async listDiscarded(limit: number): Promise<DiscardedUpload[]> {
    const rows = await select<any>(
      `SELECT id, "imgurDeleteHash" FROM "FeedUploads" WHERE "discardedAt" IS NOT NULL
        ORDER BY "discardedAt" ASC, id ASC LIMIT :limit`,
      { limit },
    );
    return rows.map((r) => ({ id: Number(r.id), imgurDeleteHash: r.imgurDeleteHash ?? null }));
  },
  async deleteUpload(id: number) {
    await select<any>(`DELETE FROM "FeedUploads" WHERE id = :id AND "discardedAt" IS NOT NULL RETURNING id`, { id });
  },
  async postpone(id: number, now: Date) {
    await select<any>(`UPDATE "FeedUploads" SET "discardedAt" = :now WHERE id = :id AND "discardedAt" IS NOT NULL RETURNING id`, {
      id,
      now,
    });
  },
});

export type IFeedRepository = ReturnType<typeof FeedRepository>;
