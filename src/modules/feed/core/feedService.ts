import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { toPublicProfile } from "../../connections/core/helpers/publicProfile.js";
import type { CommentRow, IFeedRepository, PostRow, UploadRow, UserLite } from "../infrastructure/feedRepository.js";
import { decodeCursor, encodeCursor, paginate, parseLimit } from "./domain/cursor.js";
import {
  assertCommentHasContent,
  assertPostHasContent,
  banUntil,
  canDeleteComment,
  CONTENT_STATUS,
  CONTENT_STATUSES,
  isReaction,
  isViewable,
  parseBanInput,
  parseCommentUploadId,
  parseId,
  parseOptionalId,
  parseReaction,
  parseReactionFilter,
  parseReportInput,
  parseUploadIds,
  pinnedMark,
  reactionCountsView,
  REPORT_STATUSES,
  resolveReplyParentId,
  resolveShareTargetId,
  shouldAutoHide,
  withPinnedFirst,
} from "./domain/policy.js";
import {
  COMMENT_BODY_MAX,
  escapeLike,
  extractFirstUrl,
  extractHashtags,
  extractMentionCandidates,
  mentionHandle,
  normalizeTag,
  POST_BODY_MAX,
  resolveMentions,
  sanitizeUserText,
} from "./domain/text.js";
import { FeedError, feedBanned, feedInvalid, feedNotFound, feedNotLinked, feedNotModerator } from "./feedErrors.js";
import type { FeedPushEvent, IFeedNotifier } from "./feedNotifier.js";
import type { IImgurClient } from "./images/imgurClient.js";
import { ImgurError } from "./images/imgurClient.js";
import { MAX_IMAGE_BYTES, sniffImage } from "./images/imageSniff.js";
import { toPublicPreview, type ILinkPreviewService, type LinkPreview } from "./linkPreview/linkPreviewService.js";
import { MAX_URL_LENGTH } from "./linkPreview/urlPolicy.js";

export type Viewer = { userId: number; blockedUserIds: Set<number> };

/**
 * Quién modera: un admin del panel (se audita en AdminMemberAudits; adminId null = sin
 * auditoría, solo tests) o un moderador del feed desde la app (FeedModerationLogs).
 */
export type ModActor = { kind: "panel"; adminId: number | null } | { kind: "app"; userId: number };

/** handle: lo que se escribe para mencionarlo (@handle), sin espacios. */
type AuthorView = { userId: number; username: string; handle: string; displayName: string; avatar: string | null; isPro: boolean };

export type FeedPostView = {
  id: number;
  author: AuthorView;
  body: string;
  images: Array<{ uploadId: number; url: string; width: number; height: number }>;
  linkPreview: LinkPreview | null;
  mentions: Array<{ username: string; userId: number }>;
  sharedPost: FeedPostView | { id: number; unavailable: true } | null;
  createdAt: string;
  editedAt: string | null;
  reactions: { counts: Record<string, number>; mine: string | null };
  commentCount: number;
  shareCount: number;
  pinned: "global" | "profile" | null;
  canEdit: boolean;
  canDelete: boolean;
  // Solo en la API de admin:
  status?: string;
  globalPinnedAt?: string | null;
  profilePinnedAt?: string | null;
};

export type FeedCommentView = {
  id: number;
  postId: number;
  parentCommentId: number | null;
  author: AuthorView;
  body: string;
  /** Una imagen como máximo (mismo formato que las de las publicaciones). */
  image: { uploadId: number; url: string; width: number; height: number } | null;
  mentions: Array<{ username: string; userId: number }>;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
  replies?: FeedCommentView[];
  replyCount?: number;
  status?: string;
};

const REPLIES_PREVIEW = 3;
const SEARCH_LIMIT = 8;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Reacción propia tal como sale de la base: solo si es una clave conocida. */
const mineReaction = (raw: string | undefined): string | null => (isReaction(raw) ? raw : null);

/** Quién reaccionó: solo datos públicos del perfil (como el autor de un comentario). */
export type FeedReactorView = { user: AuthorView; reaction: string };

const authorView = (u: UserLite | undefined, userId: number): AuthorView => {
  if (!u) return { userId, username: "", handle: "", displayName: "", avatar: null, isPro: false };
  const p = toPublicProfile(u);
  return {
    userId: p.id,
    username: p.username,
    handle: mentionHandle(p.username),
    displayName: p.displayName || p.username,
    avatar: p.avatarUrl,
    isPro: p.isPro,
  };
};

export type FeedServiceDeps = {
  repo: IFeedRepository;
  previews: ILinkPreviewService;
  imgur: IImgurClient;
  notifier: IFeedNotifier;
  now?: () => Date;
  logger?: Pick<Console, "warn">;
};

export const FeedService = (deps: FeedServiceDeps) => {
  const { repo, previews, imgur, notifier } = deps;
  const now = deps.now ?? (() => new Date());
  const logger = deps.logger ?? console;

  // ---------- identidad y permisos ----------

  const viewerFor = async (userId: number): Promise<Viewer> => {
    if (!(await repo.isActiveUser(userId))) throw new CodedError(ERROR_CODES.AUTH_INVALID_TOKEN, "Sesión inválida", 401);
    return { userId, blockedUserIds: await repo.blockedUserIds(userId) };
  };

  /** Escribir: cuenta activa, vinculada al foro y sin suspensión vigente. */
  const writerFor = async (userId: number): Promise<Viewer> => {
    const viewer = await viewerFor(userId);
    if (!(await repo.hasForumLink(userId))) throw feedNotLinked();
    const ban = await repo.activeBan(userId, now());
    if (ban) throw feedBanned(ban.until);
    return viewer;
  };

  const canSee = (p: { status: string; authorActive: boolean; authorUserId: number }, viewer: Viewer) => isViewable(p, viewer);

  const displayNameOf = async (userId: number): Promise<string> => {
    const u = (await repo.findUsers([userId])).get(userId);
    return u ? authorView(u, userId).displayName : "";
  };

  // ---------- armado de respuestas ----------

  const hydratePosts = async (rows: PostRow[], viewer: Viewer | null): Promise<FeedPostView[]> => {
    if (!rows.length) return [];
    const admin = viewer === null;
    const sharedIds = rows.map((r) => r.sharedPostId).filter((x): x is number => x !== null);
    const sharedMap = await repo.findPosts(sharedIds);
    const shownShared = [...sharedMap.values()].filter((p) => admin || canSee(p, viewer!));
    const all = [...rows, ...shownShared.filter((p) => !rows.some((r) => r.id === p.id))];
    const ids = all.map((p) => p.id);

    const uploadIds = all.flatMap((p) => p.imageUploadIds);
    const [uploads, previewsMap, users, mentions, counts, mine] = await Promise.all([
      repo.findUploads(uploadIds),
      repo.findPreviews(all.map((p) => p.linkPreviewId).filter((x): x is number => x !== null)),
      repo.findUsers(all.map((p) => p.authorUserId)),
      repo.mentionsFor("post", ids),
      repo.reactionCounts(ids),
      viewer ? repo.myReactions(ids, viewer.userId) : Promise.resolve(new Map<number, string>()),
    ]);
    const uploadById = new Map<number, UploadRow>(uploads.map((u) => [u.id, u]));

    const build = (p: PostRow, nested: boolean): FeedPostView => {
      let sharedPost: FeedPostView["sharedPost"] = null;
      if (!nested && p.sharedPostId !== null) {
        const original = sharedMap.get(p.sharedPostId);
        sharedPost = original && (admin || canSee(original, viewer!)) ? build(original, true) : { id: p.sharedPostId, unavailable: true };
      }
      const isMine = viewer !== null && viewer.userId === p.authorUserId;
      const view: FeedPostView = {
        id: p.id,
        author: authorView(users.get(p.authorUserId), p.authorUserId),
        body: p.body,
        images: p.imageUploadIds
          .map((id) => uploadById.get(id))
          .filter((u): u is UploadRow => !!u && u.postId === p.id)
          .map((u) => ({ uploadId: u.id, url: u.url, width: u.width, height: u.height })),
        linkPreview: p.linkPreviewId !== null ? toPublicPreview(previewsMap.get(p.linkPreviewId) ?? null) : null,
        mentions: (mentions.get(p.id) ?? [])
          .filter((m) => admin || !viewer!.blockedUserIds.has(m.userId))
          .map((m) => ({ username: m.username, userId: m.userId })),
        sharedPost,
        createdAt: p.createdAt.toISOString(),
        editedAt: iso(p.editedAt),
        reactions: { counts: reactionCountsView(counts.get(p.id)), mine: mineReaction(mine.get(p.id)) },
        commentCount: p.commentCount,
        shareCount: p.shareCount,
        pinned: pinnedMark(p),
        canEdit: isMine,
        canDelete: isMine,
      };
      if (admin) {
        view.status = p.status;
        view.globalPinnedAt = iso(p.globalPinnedAt);
        view.profilePinnedAt = iso(p.profilePinnedAt);
      }
      return view;
    };
    return rows.map((r) => build(r, false));
  };

  const hydrateComments = async (
    rows: CommentRow[],
    viewer: Viewer | null,
    post: PostRow,
    replies?: { list: CommentRow[]; counts: Map<number, number> },
  ): Promise<FeedCommentView[]> => {
    if (!rows.length) return [];
    const all = [...rows, ...(replies?.list ?? [])];
    const [users, mentions, images] = await Promise.all([
      repo.findUsers(all.map((c) => c.authorUserId)),
      repo.mentionsFor("comment", all.map((c) => c.id)),
      repo.uploadsForComments(all.map((c) => c.id)),
    ]);
    const build = (c: CommentRow): FeedCommentView => {
      const img = images.get(c.id);
      const view: FeedCommentView = {
        id: c.id,
        postId: c.postId,
        parentCommentId: c.parentCommentId,
        author: authorView(users.get(c.authorUserId), c.authorUserId),
        body: c.body,
        image:
          img && img.userId === c.authorUserId && !img.discardedAt
            ? { uploadId: img.id, url: img.url, width: img.width, height: img.height }
            : null,
        mentions: (mentions.get(c.id) ?? [])
          .filter((m) => viewer === null || !viewer.blockedUserIds.has(m.userId))
          .map((m) => ({ username: m.username, userId: m.userId })),
        createdAt: c.createdAt.toISOString(),
        editedAt: iso(c.editedAt),
        canEdit: viewer !== null && viewer.userId === c.authorUserId,
        canDelete: viewer !== null && canDeleteComment(viewer.userId, c, post),
      };
      if (viewer === null) view.status = c.status;
      return view;
    };
    return rows.map((c) => {
      const view = build(c);
      if (replies && c.parentCommentId === null) {
        view.replies = replies.list.filter((r) => r.parentCommentId === c.id).map(build);
        view.replyCount = replies.counts.get(c.id) ?? 0;
      }
      return view;
    });
  };

  const hydrateOne = async (post: PostRow, viewer: Viewer | null) => (await hydratePosts([post], viewer))[0];

  /** Publicación visible para quien mira, o 404. */
  const visiblePost = async (id: number, viewer: Viewer): Promise<PostRow> => {
    const post = await repo.findPost(id);
    if (!post || !canSee(post, viewer)) throw feedNotFound();
    return post;
  };

  /** Publicación propia y visible (editar, borrar, fijar), o 404. */
  const ownPost = async (id: number, viewer: Viewer): Promise<PostRow> => {
    const post = await visiblePost(id, viewer);
    if (post.authorUserId !== viewer.userId) throw feedNotFound();
    return post;
  };

  // ---------- texto: vista previa, hashtags, menciones ----------

  const previewIdFor = async (body: string): Promise<number | null> => {
    const url = extractFirstUrl(body);
    if (!url) return null;
    try {
      const stored = await previews.getStored(url);
      return stored && stored.ok ? stored.id : null;
    } catch (error) {
      logger.warn("[feed] vista previa falló:", error instanceof Error ? error.name : "error");
      return null;
    }
  };

  const mentionedUsers = async (body: string, selfId: number) => {
    const candidates = extractMentionCandidates(body);
    if (!candidates.length) return [];
    const found = await repo.findActiveUsersByLowerUsernames([...new Set(candidates.flat())]);
    // Por handle ("enzo_aosa") y por username exacto; si chocan, gana el username exacto.
    const byName = new Map<string, { userId: number; username: string }>();
    for (const u of found) byName.set(mentionHandle(u.username).toLowerCase(), { userId: u.userId, username: mentionHandle(u.username) });
    for (const u of found) byName.set(u.username.toLowerCase(), { userId: u.userId, username: mentionHandle(u.username) });
    return resolveMentions(candidates, byName, selfId);
  };

  /** Uploads válidos para una publicación: del usuario y libres (o ya de esta publicación). */
  const checkUploads = async (ids: number[], userId: number, postId: number | null): Promise<UploadRow[]> => {
    if (!ids.length) return [];
    const rows = await repo.findUploads(ids);
    const ok = ids.every((id) => {
      const u = rows.find((r) => r.id === id);
      return (
        u &&
        u.userId === userId &&
        !u.discardedAt &&
        (u.commentId ?? null) === null &&
        (u.postId === null || (postId !== null && u.postId === postId))
      );
    });
    if (!ok) throw new FeedError(ERROR_CODES.FEED_INVALID_UPLOADS, "Alguna imagen no es válida o ya se usó", 400);
    return rows;
  };

  const uploadsMismatch = () => new FeedError(ERROR_CODES.FEED_INVALID_UPLOADS, "Alguna imagen no es válida o ya se usó", 400);

  const deleteFromImgurLater = (uploads: UploadRow[]) => {
    const pending = uploads.filter((u) => u.imgurDeleteHash);
    if (!pending.length) return;
    setImmediate(() => {
      (async () => {
        for (const u of pending) {
          if (await imgur.remove(u.imgurDeleteHash as string)) {
            await repo.clearDeleteHash(u.id).catch(() => undefined);
          }
        }
      })().catch(() => logger.warn("[feed] no se pudieron borrar imágenes de Imgur"));
    });
  };

  const mentionEvents = (userIds: number[], actorUserId: number, actorName: string, postId: number, where: "post" | "comment", commentId?: number): FeedPushEvent[] =>
    userIds.map((recipientUserId) => ({ type: "feed_mention", recipientUserId, actorUserId, actorName, postId, commentId, where }));

  const reactionState = async (postId: number, userId: number) => {
    const [counts, mine] = await Promise.all([repo.reactionCounts([postId]), repo.myReactions([postId], userId)]);
    return { counts: reactionCountsView(counts.get(postId)), mine: mineReaction(mine.get(postId)) };
  };

  // ---------- listas ----------

  const parseTab = (raw: unknown): "all" | "friends" => {
    if (raw === undefined || raw === "" || raw === "all") return "all";
    if (raw === "friends") return "friends";
    throw feedInvalid("tab debe ser all o friends");
  };

  const listWithPinned = async (
    viewer: Viewer,
    query: { cursor: unknown; limit: unknown },
    mode: "all" | "friends" | "user" | "hashtag",
    extra: { userId?: number; tag?: string },
    pinned: PostRow | null,
  ) => {
    const cursor = decodeCursor(query.cursor);
    const limit = parseLimit(query.limit);
    const pin = pinned && canSee(pinned, viewer) ? pinned : null;
    const rows = await repo.listVisiblePosts({
      viewerId: viewer.userId,
      mode,
      ...extra,
      cursor,
      limit,
      excludeIds: pin ? [pin.id] : [],
    });
    const { page, nextCursor } = paginate(rows, limit);
    const items = withPinnedFirst(pin, page, cursor === null);
    return { items: await hydratePosts(items, viewer), nextCursor };
  };

  // ---------- moderación (panel y moderadores de la app) ----------

  const audit = async (
    by: ModActor,
    action: string,
    target: { type: "post" | "comment"; id: number; authorUserId: number },
    payload: Record<string, unknown>,
    t: Parameters<Parameters<IFeedRepository["inTransaction"]>[0]>[0],
  ) => {
    if (by.kind === "app") {
      await repo.appendModerationLog(
        { moderatorUserId: by.userId, action, targetType: target.type, targetId: target.id, authorUserId: target.authorUserId, payload, now: now() },
        t,
      );
    } else if (by.adminId !== null) {
      await repo.appendAudit(by.adminId, action, payload, t);
    }
  };

  /** FeedReports.resolvedBy es el id del admin del panel; lo que cierra un moderador queda en su log. */
  const resolverOf = (by: ModActor) => (by.kind === "panel" ? by.adminId : null);

  /** El panel modera lo visible y lo oculto (nunca lo borrado); un moderador de la app, solo lo visible. */
  const canTouch = (by: ModActor, status: string) =>
    by.kind === "panel" ? status !== CONTENT_STATUS.DELETED : status === CONTENT_STATUS.VISIBLE;

  const changedMeanwhile = (what: "post" | "comment") =>
    new FeedError(ERROR_CODES.FEED_CANNOT_RESTORE, `${what === "post" ? "La publicación" : "El comentario"} cambió mientras tanto: recargá`, 409);

  /**
   * Corrige el texto de una publicación ajena (y puede quitar imágenes, no agregar).
   * No se avisa a los mencionados: sería un push a nombre del autor que el autor no mandó.
   */
  const moderateEditPost = async (by: ModActor, id: number, input: unknown) => {
    const post = await repo.findPost(id);
    if (!post) throw feedNotFound();
    if (post.status === CONTENT_STATUS.DELETED) {
      throw new FeedError(ERROR_CODES.FEED_CANNOT_RESTORE, "La publicación está borrada: no se puede editar", 409);
    }
    if (!canTouch(by, post.status)) throw feedNotFound();
    const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const body = sanitizeUserText(b.body, { min: 0, max: POST_BODY_MAX, field: "El texto" });
    const uploadIds = parseUploadIds(b.uploadIds) ?? post.imageUploadIds;
    if (uploadIds.some((u) => !post.imageUploadIds.includes(u))) throw feedInvalid("Al moderar solo se pueden quitar imágenes");
    assertPostHasContent(body, uploadIds.length, post.sharedPostId !== null);
    const linkPreviewId = await previewIdFor(body);
    const tags = extractHashtags(body);
    const mentions = await mentionedUsers(body, post.authorUserId);
    const at = now();
    const detached = await repo.inTransaction(async (t) => {
      const locked = await repo.findPost(id, t, true);
      if (!locked || !canTouch(by, locked.status)) throw changedMeanwhile("post");
      const out = await repo.detachUploads(id, uploadIds, t);
      await repo.updatePostContent(id, { body, uploadIds, linkPreviewId, now: at }, t);
      await repo.replaceHashtags(id, tags, t);
      await repo.replaceMentions({ postId: id }, mentions.map((m) => m.userId), at, t);
      await audit(
        by,
        "feed_post_edit",
        { type: "post", id, authorUserId: post.authorUserId },
        { postId: id, authorUserId: post.authorUserId, previousBody: post.body, body, removedUploadIds: out.map((u) => u.id) },
        t,
      );
      return out;
    });
    deleteFromImgurLater(detached);
  };

  const moderateEditComment = async (by: ModActor, id: number, input: unknown) => {
    const comment = await repo.findComment(id);
    if (!comment) throw feedNotFound();
    if (comment.status === CONTENT_STATUS.DELETED) {
      throw new FeedError(ERROR_CODES.FEED_CANNOT_RESTORE, "El comentario está borrado: no se puede editar", 409);
    }
    if (!canTouch(by, comment.status)) throw feedNotFound();
    const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const body = sanitizeUserText(b.body, { min: 0, max: COMMENT_BODY_MAX, field: "El comentario" });
    if (b.removeImage !== undefined && typeof b.removeImage !== "boolean") throw feedInvalid("removeImage debe ser true o false");
    const removeImage = b.removeImage === true;
    const hasImage = (await repo.uploadsForComments([id])).has(id);
    assertCommentHasContent(body, hasImage && !removeImage);
    const mentions = await mentionedUsers(body, comment.authorUserId);
    const at = now();
    const detached = await repo.inTransaction(async (t) => {
      const fresh = await repo.findComment(id, t);
      if (!fresh || !canTouch(by, fresh.status)) throw changedMeanwhile("comment");
      await repo.updateCommentBody(id, body, at, t);
      await repo.replaceMentions({ commentId: id }, mentions.map((m) => m.userId), at, t);
      const out = removeImage ? await repo.detachCommentUploads(id, t) : [];
      await audit(
        by,
        "feed_comment_edit",
        { type: "comment", id, authorUserId: comment.authorUserId },
        { commentId: id, postId: comment.postId, authorUserId: comment.authorUserId, previousBody: comment.body, body, removedUploadIds: out.map((u) => u.id) },
        t,
      );
      return out;
    });
    deleteFromImgurLater(detached);
  };

  const statusFor = (action: "hide" | "restore" | "delete") =>
    action === "hide" ? CONTENT_STATUS.HIDDEN_ADMIN : action === "restore" ? CONTENT_STATUS.VISIBLE : CONTENT_STATUS.DELETED;

  const moderatePostStatus = async (by: ModActor, id: number, action: "hide" | "restore" | "delete") => {
    const post = await repo.findPost(id);
    if (!post) throw feedNotFound();
    if (post.status === CONTENT_STATUS.DELETED) {
      throw new FeedError(ERROR_CODES.FEED_CANNOT_RESTORE, "La publicación está borrada: no se puede cambiar", 409);
    }
    if (!canTouch(by, post.status)) throw feedNotFound();
    const target = statusFor(action);
    const at = now();
    await repo.inTransaction(async (t) => {
      // Condicional al estado leído: si cambió en el medio, no se pisa.
      if (!(await repo.setPostStatus(id, target, at, t, post.status))) throw changedMeanwhile("post");
      await repo.closeReportsForTarget("post", id, action === "restore" ? "dismissed" : "resolved", resolverOf(by), at, t);
      if (post.sharedPostId !== null) await repo.recomputeShareCount(post.sharedPostId, t);
      await audit(by, `feed_post_${action}`, { type: "post", id, authorUserId: post.authorUserId }, { postId: id, authorUserId: post.authorUserId, from: post.status, to: target }, t);
    });
    if (action === "delete") deleteFromImgurLater(await repo.uploadsOfPost(id));
  };

  const moderateCommentStatus = async (by: ModActor, id: number, action: "hide" | "restore" | "delete") => {
    const comment = await repo.findComment(id);
    if (!comment) throw feedNotFound();
    if (comment.status === CONTENT_STATUS.DELETED) {
      throw new FeedError(ERROR_CODES.FEED_CANNOT_RESTORE, "El comentario está borrado: no se puede cambiar", 409);
    }
    if (!canTouch(by, comment.status)) throw feedNotFound();
    const target = statusFor(action);
    const at = now();
    const detached = await repo.inTransaction(async (t) => {
      if (!(await repo.setCommentStatus(id, target, at, t, comment.status))) throw changedMeanwhile("comment");
      const out = action === "delete" ? await repo.detachCommentUploads(id, t) : [];
      await repo.closeReportsForTarget("comment", id, action === "restore" ? "dismissed" : "resolved", resolverOf(by), at, t);
      await repo.recomputeCommentCount(comment.postId, t);
      await audit(
        by,
        `feed_comment_${action}`,
        { type: "comment", id, authorUserId: comment.authorUserId },
        { commentId: id, postId: comment.postId, authorUserId: comment.authorUserId, from: comment.status, to: target },
        t,
      );
      return out;
    });
    deleteFromImgurLater(detached);
  };

  // ---------- moderadores del feed (app) ----------

  /**
   * Moderador de la app: cuenta activa, con fila en FeedModerators (leída de la base en cada
   * llamada, sin caché) y sin suspensión vigente. Se vuelve a chequear acá aunque la ruta ya
   * tenga el middleware requireFeedModerator.
   */
  const moderatorFor = async (userId: number): Promise<Viewer> => {
    const viewer = await viewerFor(userId);
    if (!(await repo.isFeedModerator(userId))) throw feedNotModerator();
    const ban = await repo.activeBan(userId, now());
    if (ban) throw feedBanned(ban.until);
    return viewer;
  };

  /** Desde la app un moderador no modera a otro moderador (eso lo decide un admin en el panel). */
  const assertNotProtected = async (moderatorId: number, authorUserId: number) => {
    if (authorUserId !== moderatorId && (await repo.isFeedModerator(authorUserId))) {
      throw new FeedError(ERROR_CODES.FEED_MOD_PROTECTED, "No podés moderar el contenido de otro moderador: pedíselo a un admin", 403);
    }
  };

  const canModerate = async (userId: number): Promise<boolean> =>
    (await repo.isFeedModerator(userId)) && !(await repo.activeBan(userId, now()));

  /** Comentario visible para el moderador (y su publicación), o 404. */
  const visibleComment = async (rawId: unknown, viewer: Viewer) => {
    const comment = await repo.findComment(parseId(rawId));
    if (!comment || !canSee(comment, viewer)) throw feedNotFound();
    const post = await visiblePost(comment.postId, viewer);
    return { comment, post };
  };

  const parseModeratorTarget = (body: unknown): { userId: number } | { username: string } => {
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    if (b.userId !== undefined && b.userId !== null && b.userId !== "") return { userId: parseId(b.userId) };
    if (typeof b.username === "string") {
      const username = b.username.trim().replace(/^@/, "");
      if (username.length >= 1 && username.length <= 80 && !/[\u0000-\u001f\u007f]/.test(username)) return { username };
    }
    throw feedInvalid("Indicá userId o username");
  };

  return {
    // ======== lectura ========

    async feed(userId: number, query: { tab?: unknown; cursor?: unknown; limit?: unknown }) {
      const viewer = await viewerFor(userId);
      const tab = parseTab(query.tab);
      const global = await repo.findGlobalPinned();
      const page = await listWithPinned(viewer, { cursor: query.cursor, limit: query.limit }, tab, {}, global);
      return { ...page, viewer: { canModerate: await canModerate(userId) } };
    },

    async userPosts(userId: number, rawTargetId: unknown, query: { cursor?: unknown; limit?: unknown }) {
      const viewer = await viewerFor(userId);
      const targetId = parseId(rawTargetId);
      if (viewer.blockedUserIds.has(targetId)) {
        decodeCursor(query.cursor);
        parseLimit(query.limit);
        return { items: [], nextCursor: null };
      }
      const pinned = await repo.findProfilePinned(targetId);
      return listWithPinned(viewer, { cursor: query.cursor, limit: query.limit }, "user", { userId: targetId }, pinned);
    },

    async hashtagPosts(userId: number, rawTag: unknown, query: { cursor?: unknown; limit?: unknown }) {
      const viewer = await viewerFor(userId);
      const tag = normalizeTag(rawTag);
      if (!tag) throw feedInvalid("Hashtag inválido");
      return listWithPinned(viewer, { cursor: query.cursor, limit: query.limit }, "hashtag", { tag }, null);
    },

    async getPost(userId: number, rawId: unknown) {
      const viewer = await viewerFor(userId);
      return hydrateOne(await visiblePost(parseId(rawId), viewer), viewer);
    },

    async searchUsers(userId: number, rawQ: unknown) {
      const viewer = await viewerFor(userId);
      if (typeof rawQ !== "string") throw new FeedError(ERROR_CODES.FEED_INVALID_SEARCH, "Búsqueda inválida", 400);
      const q = rawQ.trim().replace(/^@/, "").toLowerCase();
      // eslint-disable-next-line no-control-regex
      if (Array.from(q).length < 2 || Array.from(q).length > 50 || /[\u0000-\u001F\u007F]/.test(q)) {
        throw new FeedError(ERROR_CODES.FEED_INVALID_SEARCH, "La búsqueda necesita entre 2 y 50 caracteres", 400);
      }
      const users = await repo.searchUsersByPrefix(viewer.userId, escapeLike(q), SEARCH_LIMIT);
      return users.map((u) => {
        const a = authorView(u, u.id);
        // username = handle: la app (también la 4.1.0) inserta "@" + username al elegir.
        return { userId: a.userId, username: a.handle, handle: a.handle, displayName: a.displayName, avatar: a.avatar };
      });
    },

    /**
     * Quién reaccionó a una publicación visible, lo más reciente primero. Sin bloqueados
     * (en ninguna dirección) ni cuentas inactivas. ?reaction= filtra por una clave.
     */
    async reactors(userId: number, rawPostId: unknown, query: { cursor?: unknown; limit?: unknown; reaction?: unknown }) {
      const viewer = await viewerFor(userId);
      const post = await visiblePost(parseId(rawPostId), viewer);
      const reaction = parseReactionFilter(query.reaction);
      const cursor = decodeCursor(query.cursor);
      const limit = parseLimit(query.limit);
      const rows = await repo.listReactors({ viewerId: viewer.userId, postId: post.id, reaction, cursor, limit });
      const { page, nextCursor } = paginate(rows, limit);
      const users = await repo.findUsers(page.map((r) => r.userId));
      const items: FeedReactorView[] = page
        .filter((r) => isReaction(r.reaction) && !viewer.blockedUserIds.has(r.userId))
        .map((r) => ({ user: authorView(users.get(r.userId), r.userId), reaction: r.reaction }));
      return { items, nextCursor };
    },

    async comments(userId: number, rawPostId: unknown, query: { cursor?: unknown; limit?: unknown }) {
      const viewer = await viewerFor(userId);
      const post = await visiblePost(parseId(rawPostId), viewer);
      const cursor = decodeCursor(query.cursor);
      const limit = parseLimit(query.limit);
      const rows = await repo.listVisibleComments({ viewerId: viewer.userId, postId: post.id, cursor, limit });
      const { page, nextCursor } = paginate(rows, limit);
      const r = await repo.repliesPreview(viewer.userId, page.map((c) => c.id), REPLIES_PREVIEW);
      return { items: await hydrateComments(page, viewer, post, { list: r.replies, counts: r.counts }), nextCursor };
    },

    async replies(userId: number, rawCommentId: unknown, query: { cursor?: unknown; limit?: unknown }) {
      const viewer = await viewerFor(userId);
      const parent = await repo.findComment(parseId(rawCommentId));
      if (!parent || !canSee(parent, viewer)) throw feedNotFound();
      const post = await visiblePost(parent.postId, viewer);
      const cursor = decodeCursor(query.cursor);
      const limit = parseLimit(query.limit);
      const rows = await repo.listVisibleComments({ viewerId: viewer.userId, parentCommentId: parent.id, cursor, limit });
      const { page, nextCursor } = paginate(rows, limit);
      return { items: await hydrateComments(page, viewer, post), nextCursor };
    },

    // ======== escritura ========

    async uploadImage(userId: number, file: { buffer?: Buffer; size?: number } | undefined) {
      await writerFor(userId);
      if (!file?.buffer || !file.buffer.length) {
        throw new FeedError(ERROR_CODES.FEED_INVALID_IMAGE, "Falta la imagen (campo image)", 400);
      }
      if (file.buffer.length > MAX_IMAGE_BYTES) {
        throw new FeedError(ERROR_CODES.FEED_IMAGE_TOO_LARGE, "La imagen supera 10 MB", 413);
      }
      const sniffed = sniffImage(file.buffer);
      if (!sniffed) throw new FeedError(ERROR_CODES.FEED_INVALID_IMAGE, "La imagen debe ser JPEG, PNG, GIF o WebP", 400);
      let uploaded;
      try {
        uploaded = await imgur.upload(file.buffer);
      } catch (error) {
        if (error instanceof ImgurError && error.kind === "not-configured") {
          throw new FeedError(ERROR_CODES.FEED_IMAGE_NOT_CONFIGURED, "La subida de imágenes no está disponible", 503);
        }
        throw new FeedError(ERROR_CODES.FEED_IMAGE_UPLOAD_FAILED, "No se pudo subir la imagen, probá de nuevo", 502);
      }
      const width = uploaded.width ?? sniffed.width;
      const height = uploaded.height ?? sniffed.height;
      const uploadId = await repo.insertUpload({ userId, url: uploaded.url, width, height, deleteHash: uploaded.deleteHash, now: now() });
      return { uploadId, url: uploaded.url, width, height };
    },

    async linkPreview(userId: number, body: unknown) {
      await writerFor(userId);
      const url = (body as { url?: unknown } | null)?.url;
      if (typeof url !== "string" || !url.trim() || url.length > MAX_URL_LENGTH) {
        throw new FeedError(ERROR_CODES.FEED_INVALID_URL, "url inválida", 400);
      }
      // Cualquier problema (URL no permitida, IP interna, timeout…) es simplemente null.
      try {
        return toPublicPreview(await previews.getStored(url));
      } catch {
        return null;
      }
    },

    async createPost(userId: number, input: unknown) {
      const viewer = await writerFor(userId);
      const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
      const body = sanitizeUserText(b.body, { min: 0, max: POST_BODY_MAX, field: "El texto" });
      const uploadIds = parseUploadIds(b.uploadIds) ?? [];
      const rawShared = parseOptionalId(b.sharedPostId);
      assertPostHasContent(body, uploadIds.length, rawShared !== null);

      let original: PostRow | null = null;
      if (rawShared !== null) {
        const target = await visiblePost(rawShared, viewer);
        const originalId = resolveShareTargetId(target);
        original = originalId === target.id ? target : await visiblePost(originalId, viewer);
        if (original.authorUserId === viewer.userId) {
          throw new FeedError(ERROR_CODES.FEED_SHARE_OWN, "No podés compartir tu propia publicación", 400);
        }
      }
      await checkUploads(uploadIds, viewer.userId, null);
      const linkPreviewId = await previewIdFor(body);
      const tags = extractHashtags(body);
      const mentions = (await mentionedUsers(body, viewer.userId)).filter((m) => !viewer.blockedUserIds.has(m.userId));
      const at = now();

      const postId = await repo.inTransaction(async (t) => {
        const id = await repo.insertPost(
          { authorUserId: viewer.userId, body, uploadIds, linkPreviewId, sharedPostId: original?.id ?? null, now: at },
          t,
        );
        if ((await repo.claimUploads(uploadIds, viewer.userId, id, t)) !== uploadIds.length) throw uploadsMismatch();
        await repo.replaceHashtags(id, tags, t);
        await repo.replaceMentions({ postId: id }, mentions.map((m) => m.userId), at, t);
        if (original) await repo.recomputeShareCount(original.id, t);
        return id;
      });

      const actorName = await displayNameOf(viewer.userId);
      const events: FeedPushEvent[] = mentionEvents(mentions.map((m) => m.userId), viewer.userId, actorName, postId, "post");
      if (original) {
        events.unshift({ type: "feed_share", recipientUserId: original.authorUserId, actorUserId: viewer.userId, actorName, postId: original.id });
      }
      notifier.notify(events);
      return hydrateOne((await repo.findPost(postId)) as PostRow, viewer);
    },

    async editPost(userId: number, rawId: unknown, input: unknown) {
      const viewer = await writerFor(userId);
      const post = await ownPost(parseId(rawId), viewer);
      const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
      if (b.sharedPostId !== undefined && b.sharedPostId !== post.sharedPostId) {
        throw feedInvalid("No se puede cambiar la publicación compartida");
      }
      const body = sanitizeUserText(b.body, { min: 0, max: POST_BODY_MAX, field: "El texto" });
      const uploadIds = parseUploadIds(b.uploadIds) ?? post.imageUploadIds;
      assertPostHasContent(body, uploadIds.length, post.sharedPostId !== null);
      await checkUploads(uploadIds, viewer.userId, post.id);
      const linkPreviewId = await previewIdFor(body);
      const tags = extractHashtags(body);
      const mentions = (await mentionedUsers(body, viewer.userId)).filter((m) => !viewer.blockedUserIds.has(m.userId));
      const at = now();

      const { detached, previous } = await repo.inTransaction(async (t) => {
        const locked = await repo.findPost(post.id, t, true);
        if (!locked || locked.status !== CONTENT_STATUS.VISIBLE) throw feedNotFound();
        if ((await repo.claimUploads(uploadIds, viewer.userId, post.id, t)) !== uploadIds.length) throw uploadsMismatch();
        const detachedUploads = await repo.detachUploads(post.id, uploadIds, t);
        await repo.updatePostContent(post.id, { body, uploadIds, linkPreviewId, now: at }, t);
        await repo.replaceHashtags(post.id, tags, t);
        const prev = await repo.replaceMentions({ postId: post.id }, mentions.map((m) => m.userId), at, t);
        return { detached: detachedUploads, previous: prev };
      });
      deleteFromImgurLater(detached);
      // Solo se avisa a los mencionados nuevos.
      const fresh = mentions.map((m) => m.userId).filter((id) => !previous.includes(id));
      if (fresh.length) notifier.notify(mentionEvents(fresh, viewer.userId, await displayNameOf(viewer.userId), post.id, "post"));
      return hydrateOne((await repo.findPost(post.id)) as PostRow, viewer);
    },

    async deletePost(userId: number, rawId: unknown) {
      const viewer = await viewerFor(userId);
      const post = await ownPost(parseId(rawId), viewer);
      await repo.inTransaction(async (t) => {
        if (!(await repo.setPostStatus(post.id, CONTENT_STATUS.DELETED, now(), t, CONTENT_STATUS.VISIBLE))) throw feedNotFound();
        if (post.sharedPostId !== null) await repo.recomputeShareCount(post.sharedPostId, t);
      });
      deleteFromImgurLater(await repo.uploadsOfPost(post.id));
      return { id: post.id, deleted: true };
    },

    async react(userId: number, rawId: unknown, body: unknown) {
      const viewer = await writerFor(userId);
      const reaction = parseReaction((body as { reaction?: unknown } | null)?.reaction);
      const post = await visiblePost(parseId(rawId), viewer);
      await repo.setReaction(post.id, viewer.userId, reaction, now());
      return reactionState(post.id, viewer.userId);
    },

    async unreact(userId: number, rawId: unknown) {
      const viewer = await writerFor(userId);
      const post = await visiblePost(parseId(rawId), viewer);
      await repo.deleteReaction(post.id, viewer.userId);
      return reactionState(post.id, viewer.userId);
    },

    async createComment(userId: number, rawPostId: unknown, input: unknown) {
      const viewer = await writerFor(userId);
      const post = await visiblePost(parseId(rawPostId), viewer);
      const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
      // Texto opcional si viene una imagen (como en las publicaciones).
      const body = sanitizeUserText(b.body, { min: 0, max: COMMENT_BODY_MAX, field: "El comentario" });
      const uploadId = parseCommentUploadId(b.uploadId);
      assertCommentHasContent(body, uploadId !== null);
      const rawParent = parseOptionalId(b.parentCommentId);
      let parent: CommentRow | null = null;
      let direct: CommentRow | null = null;
      if (rawParent !== null) {
        direct = await repo.findComment(rawParent);
        if (!direct || direct.postId !== post.id || !canSee(direct, viewer)) throw feedNotFound();
        const topId = resolveReplyParentId(direct);
        parent = topId === direct.id ? direct : await repo.findComment(topId);
        if (!parent || parent.postId !== post.id || !canSee(parent, viewer)) throw feedNotFound();
      }
      if (uploadId !== null) await checkUploads([uploadId], viewer.userId, null);
      const mentions = (await mentionedUsers(body, viewer.userId)).filter((m) => !viewer.blockedUserIds.has(m.userId));
      const at = now();
      const commentId = await repo.inTransaction(async (t) => {
        const id = await repo.insertComment({ postId: post.id, authorUserId: viewer.userId, parentCommentId: parent?.id ?? null, body, now: at }, t);
        // Claim atómico: si otro pedido la tomó en el medio, se aborta todo (rollback del comentario).
        if (uploadId !== null && !(await repo.claimCommentUpload(uploadId, viewer.userId, id, t))) throw uploadsMismatch();
        await repo.replaceMentions({ commentId: id }, mentions.map((m) => m.userId), at, t);
        await repo.recomputeCommentCount(post.id, t);
        return id;
      });

      const actorName = await displayNameOf(viewer.userId);
      const imageOnly = !body && uploadId !== null;
      const base = { actorUserId: viewer.userId, actorName, postId: post.id, commentId, ...(imageOnly ? { imageOnly } : {}) };
      // Respuesta: avisa al autor del comentario de primer nivel y, si respondió a una
      // respuesta, también al autor de esa respuesta. El autor del post recibe feed_comment
      // salvo que ya le llegue un feed_reply. Nunca al propio actor (lo filtra el notifier).
      const events: FeedPushEvent[] = [];
      if (parent) {
        for (const recipientUserId of new Set([parent.authorUserId, direct?.authorUserId ?? parent.authorUserId])) {
          if (recipientUserId !== viewer.userId) events.push({ type: "feed_reply", recipientUserId, ...base });
        }
      }
      if (post.authorUserId !== viewer.userId && !events.some((e) => e.recipientUserId === post.authorUserId)) {
        events.push({ type: "feed_comment", recipientUserId: post.authorUserId, ...base });
      }
      const already = new Set(events.map((e) => e.recipientUserId));
      events.push(...mentionEvents(mentions.map((m) => m.userId).filter((id) => !already.has(id)), viewer.userId, actorName, post.id, "comment", commentId));
      notifier.notify(events);

      const created = (await repo.findComment(commentId)) as CommentRow;
      const [view] = await hydrateComments([created], viewer, post);
      return parent ? view : { ...view, replies: [], replyCount: 0 };
    },

    async editComment(userId: number, rawId: unknown, input: unknown) {
      const viewer = await writerFor(userId);
      const comment = await repo.findComment(parseId(rawId));
      if (!comment || comment.authorUserId !== viewer.userId || !canSee(comment, viewer)) throw feedNotFound();
      const post = await visiblePost(comment.postId, viewer);
      // La imagen no se cambia al editar (se borra y se vuelve a comentar); sí permite texto vacío si la tiene.
      const body = sanitizeUserText((input as { body?: unknown } | null)?.body, { min: 0, max: COMMENT_BODY_MAX, field: "El comentario" });
      assertCommentHasContent(body, (await repo.uploadsForComments([comment.id])).has(comment.id));
      const mentions = (await mentionedUsers(body, viewer.userId)).filter((m) => !viewer.blockedUserIds.has(m.userId));
      const at = now();
      const previous = await repo.inTransaction(async (t) => {
        await repo.updateCommentBody(comment.id, body, at, t);
        return repo.replaceMentions({ commentId: comment.id }, mentions.map((m) => m.userId), at, t);
      });
      const fresh = mentions.map((m) => m.userId).filter((id) => !previous.includes(id));
      if (fresh.length) notifier.notify(mentionEvents(fresh, viewer.userId, await displayNameOf(viewer.userId), post.id, "comment", comment.id));
      const [view] = await hydrateComments([(await repo.findComment(comment.id)) as CommentRow], viewer, post);
      return view;
    },

    async deleteComment(userId: number, rawId: unknown) {
      const viewer = await viewerFor(userId);
      const comment = await repo.findComment(parseId(rawId));
      if (!comment || !canSee(comment, viewer)) throw feedNotFound();
      const post = await visiblePost(comment.postId, viewer);
      if (!canDeleteComment(viewer.userId, comment, post)) throw feedNotFound();
      const detached = await repo.inTransaction(async (t) => {
        if (!(await repo.setCommentStatus(comment.id, CONTENT_STATUS.DELETED, now(), t, CONTENT_STATUS.VISIBLE))) return [];
        await repo.recomputeCommentCount(post.id, t);
        return repo.detachCommentUploads(comment.id, t);
      });
      deleteFromImgurLater(detached);
      return { id: comment.id, deleted: true };
    },

    async pin(userId: number, rawId: unknown) {
      const viewer = await writerFor(userId);
      const post = await ownPost(parseId(rawId), viewer);
      await repo.inTransaction(async (t) => {
        await repo.lockPins(t, viewer.userId);
        const locked = await repo.findPost(post.id, t, true);
        if (!locked || locked.status !== CONTENT_STATUS.VISIBLE) throw feedNotFound();
        // Fijar otra desfija la anterior (como máximo una por autor).
        await repo.setProfilePin(viewer.userId, post.id, now(), t);
      });
      return hydrateOne((await repo.findPost(post.id)) as PostRow, viewer);
    },

    async unpin(userId: number, rawId: unknown) {
      const viewer = await viewerFor(userId);
      const post = await ownPost(parseId(rawId), viewer);
      await repo.clearProfilePin(viewer.userId, post.id, undefined);
      return hydrateOne((await repo.findPost(post.id)) as PostRow, viewer);
    },

    /** true si se creó el reporte (201); false si ya existía (200 sin cambios). */
    async report(userId: number, input: unknown): Promise<boolean> {
      const viewer = await writerFor(userId);
      const r = parseReportInput(input);
      let postIdForCounts: number;
      let sharedOf: number | null = null;
      if (r.targetType === "post") {
        const post = await visiblePost(r.targetId, viewer);
        if (post.authorUserId === viewer.userId) throw new FeedError(ERROR_CODES.FEED_REPORT_OWN, "No podés reportar tu propio contenido", 400);
        postIdForCounts = post.id;
        sharedOf = post.sharedPostId;
      } else {
        const comment = await repo.findComment(r.targetId);
        if (!comment || !canSee(comment, viewer)) throw feedNotFound();
        await visiblePost(comment.postId, viewer);
        if (comment.authorUserId === viewer.userId) throw new FeedError(ERROR_CODES.FEED_REPORT_OWN, "No podés reportar tu propio contenido", 400);
        postIdForCounts = comment.postId;
      }
      const created = await repo.insertReport({ reporterUserId: viewer.userId, ...r, now: now() });
      if (!created) return false;
      const reporters = await repo.countOpenReporters(r.targetType, r.targetId);
      if (shouldAutoHide(CONTENT_STATUS.VISIBLE, reporters)) {
        await repo.inTransaction(async (t) => {
          if (r.targetType === "post") {
            const changed = await repo.setPostStatus(r.targetId, CONTENT_STATUS.HIDDEN_AUTO, now(), t, CONTENT_STATUS.VISIBLE);
            if (changed && sharedOf !== null) await repo.recomputeShareCount(sharedOf, t);
          } else {
            const changed = await repo.setCommentStatus(r.targetId, CONTENT_STATUS.HIDDEN_AUTO, now(), t, CONTENT_STATUS.VISIBLE);
            if (changed) await repo.recomputeCommentCount(postIdForCounts, t);
          }
        });
      }
      return true;
    },

    // ======== moderadores del feed (app) ========

    /** { canModerate } para que la app muestre las opciones; la autorización real está en mod.*. */
    async viewerInfo(userId: number) {
      await viewerFor(userId);
      return { canModerate: await canModerate(userId) };
    },

    mod: {
      async editPost(userId: number, rawId: unknown, input: unknown) {
        const viewer = await moderatorFor(userId);
        const post = await visiblePost(parseId(rawId), viewer);
        await assertNotProtected(viewer.userId, post.authorUserId);
        await moderateEditPost({ kind: "app", userId: viewer.userId }, post.id, input);
        return hydrateOne((await repo.findPost(post.id)) as PostRow, viewer);
      },

      async deletePost(userId: number, rawId: unknown) {
        const viewer = await moderatorFor(userId);
        const post = await visiblePost(parseId(rawId), viewer);
        await assertNotProtected(viewer.userId, post.authorUserId);
        await moderatePostStatus({ kind: "app", userId: viewer.userId }, post.id, "delete");
        return { id: post.id, deleted: true };
      },

      async editComment(userId: number, rawId: unknown, input: unknown) {
        const viewer = await moderatorFor(userId);
        const { comment, post } = await visibleComment(rawId, viewer);
        await assertNotProtected(viewer.userId, comment.authorUserId);
        await moderateEditComment({ kind: "app", userId: viewer.userId }, comment.id, input);
        const [view] = await hydrateComments([(await repo.findComment(comment.id)) as CommentRow], viewer, post);
        return view;
      },

      async deleteComment(userId: number, rawId: unknown) {
        const viewer = await moderatorFor(userId);
        const { comment } = await visibleComment(rawId, viewer);
        await assertNotProtected(viewer.userId, comment.authorUserId);
        await moderateCommentStatus({ kind: "app", userId: viewer.userId }, comment.id, "delete");
        return { id: comment.id, deleted: true };
      },
    },

    // ======== admin ========

    admin: {
      async reports(query: { status?: unknown; limit?: unknown; offset?: unknown }) {
        const status = query.status === undefined || query.status === "" ? "open" : query.status;
        if (typeof status !== "string" || !(REPORT_STATUSES as readonly string[]).includes(status)) throw feedInvalid("status inválido");
        const limit = parseLimit(query.limit, 50, 100);
        const offsetRaw = query.offset;
        if (offsetRaw !== undefined && offsetRaw !== "" && (typeof offsetRaw !== "string" || !/^[0-9]{1,6}$/.test(offsetRaw))) {
          throw feedInvalid("offset inválido");
        }
        const offset = offsetRaw ? Number(offsetRaw) : 0;
        const targets = await repo.reportedTargets(status, limit, offset);
        const reports = await repo.reportsForTargets(status, targets);
        const postIds = targets.filter((x) => x.targetType === "post").map((x) => x.targetId);
        const commentMap = await repo.findComments(targets.filter((x) => x.targetType === "comment").map((x) => x.targetId));
        const parentPostIds = [...commentMap.values()].map((c) => c.postId);
        const postMap = await repo.findPosts([...postIds, ...parentPostIds]);
        const postViews = new Map((await hydratePosts([...postMap.values()], null)).map((v) => [v.id, v]));
        const users = await repo.findUsers(reports.map((x) => x.reporterUserId));

        const items = [];
        for (const target of targets) {
          let content: FeedPostView | FeedCommentView | null = null;
          let post: FeedPostView | undefined;
          if (target.targetType === "post") {
            content = postViews.get(target.targetId) ?? null;
          } else {
            const c = commentMap.get(target.targetId);
            const parentPost = c ? postMap.get(c.postId) : undefined;
            if (c && parentPost) {
              content = (await hydrateComments([c], null, parentPost))[0];
              post = postViews.get(parentPost.id);
            }
          }
          const own = reports.filter((x) => x.targetType === target.targetType && x.targetId === target.targetId);
          items.push({
            targetType: target.targetType,
            targetId: target.targetId,
            content,
            ...(post ? { post } : {}),
            reportCount: own.length,
            reasons: [...new Set(own.map((x) => x.reason))],
            reports: own.map((x) => {
              const u = users.get(x.reporterUserId);
              const a = u ? authorView(u, u.id) : null;
              return {
                id: x.id,
                reporterUserId: x.reporterUserId,
                reporter: a ? { userId: a.userId, username: a.username, displayName: a.displayName } : null,
                reason: x.reason,
                note: x.note,
                status: x.status,
                createdAt: x.createdAt.toISOString(),
              };
            }),
          });
        }
        return { items, status, limit, offset };
      },

      async posts(query: { cursor?: unknown; limit?: unknown; q?: unknown; userId?: unknown; status?: unknown }) {
        const cursor = decodeCursor(query.cursor);
        const limit = parseLimit(query.limit);
        let qLike: string | null = null;
        if (query.q !== undefined && query.q !== "") {
          if (typeof query.q !== "string" || query.q.length > 100) throw feedInvalid("q inválido");
          const q = query.q.trim().toLowerCase();
          qLike = q ? escapeLike(q) : null;
        }
        const userId = query.userId === undefined || query.userId === "" ? null : parseId(query.userId);
        let status: string | null = null;
        if (query.status !== undefined && query.status !== "") {
          if (typeof query.status !== "string" || !CONTENT_STATUSES.includes(query.status)) throw feedInvalid("status inválido");
          status = query.status;
        }
        const rows = await repo.adminListPosts({ cursor, limit, qLike, userId, status });
        const { page, nextCursor } = paginate(rows, limit);
        return { items: await hydratePosts(page, null), nextCursor };
      },

      /** Resumen para la campana del panel: cuántos contenidos tienen denuncias abiertas y las últimas. */
      async reportsSummary() {
        const { openTargets, openReports, latest } = await repo.openReportsSummary(5);
        const posts = await repo.findPosts(latest.filter((x) => x.targetType === "post").map((x) => x.targetId));
        const comments = await repo.findComments(latest.filter((x) => x.targetType === "comment").map((x) => x.targetId));
        const users = await repo.findUsers(latest.map((x) => x.reporterUserId));
        const snippet = (text: string | undefined) => {
          const t = (text ?? "").replace(/\s+/g, " ").trim();
          return t.length > 90 ? `${t.slice(0, 89)}…` : t;
        };
        return {
          openTargets,
          openReports,
          lastReportAt: latest[0]?.createdAt.toISOString() ?? null,
          latest: latest.map((x) => {
            const u = users.get(x.reporterUserId);
            return {
              id: x.id,
              targetType: x.targetType,
              targetId: x.targetId,
              reason: x.reason,
              createdAt: x.createdAt.toISOString(),
              reporter: u ? { userId: u.id, username: u.username } : null,
              snippet: snippet(x.targetType === "post" ? posts.get(x.targetId)?.body : comments.get(x.targetId)?.body) || (x.targetType === "comment" ? "(imagen)" : ""),
            };
          }),
        };
      },

      /** Moderación desde el panel: misma lógica que los moderadores de la app (ver moderate*). */
      async editPost(adminId: number | null, rawId: unknown, input: unknown) {
        const id = parseId(rawId);
        await moderateEditPost({ kind: "panel", adminId }, id, input);
        return hydrateOne((await repo.findPost(id)) as PostRow, null);
      },

      async editComment(adminId: number | null, rawId: unknown, input: unknown) {
        const id = parseId(rawId);
        await moderateEditComment({ kind: "panel", adminId }, id, input);
        const comment = (await repo.findComment(id)) as CommentRow;
        const post = (await repo.findPost(comment.postId)) as PostRow;
        return (await hydrateComments([comment], null, post))[0];
      },

      async setPostStatus(adminId: number | null, rawId: unknown, action: "hide" | "restore" | "delete") {
        const id = parseId(rawId);
        await moderatePostStatus({ kind: "panel", adminId }, id, action);
        return hydrateOne((await repo.findPost(id)) as PostRow, null);
      },

      async setCommentStatus(adminId: number | null, rawId: unknown, action: "hide" | "restore" | "delete") {
        const id = parseId(rawId);
        await moderateCommentStatus({ kind: "panel", adminId }, id, action);
        const comment = (await repo.findComment(id)) as CommentRow;
        const post = (await repo.findPost(comment.postId)) as PostRow;
        return (await hydrateComments([comment], null, post))[0];
      },

      // ---- moderadores del feed (usuarios de la app) ----

      async moderators() {
        const rows = await repo.listFeedModerators();
        const users = await repo.findUsers(rows.map((r) => r.userId));
        return rows.map((r) => {
          const a = authorView(users.get(r.userId), r.userId);
          return {
            userId: r.userId,
            username: a.username,
            displayName: a.displayName,
            avatar: a.avatar,
            active: users.get(r.userId)?.status === true,
            createdBy: r.createdBy,
            createdAt: r.createdAt.toISOString(),
          };
        });
      },

      /** Admin o el permiso "feed" del panel (la ruta usa requirePanelAccess). Idempotente. */
      async addModerator(adminId: number | null, body: unknown) {
        const target = parseModeratorTarget(body);
        const userId = "userId" in target ? target.userId : await repo.findUserIdByUsername(target.username);
        if (userId === null) throw feedNotFound();
        const user = (await repo.findUsers([userId])).get(userId);
        if (!user || user.status !== true) throw feedNotFound();
        const added = await repo.inTransaction(async (t) => {
          const created = await repo.addFeedModerator({ userId, createdBy: adminId, now: now() }, t);
          if (created && adminId !== null) await repo.appendAudit(adminId, "feed_moderator_add", { userId, username: user.username }, t);
          return created;
        });
        const a = authorView(user, userId);
        return { userId, username: a.username, displayName: a.displayName, added, alreadyModerator: !added };
      },

      async removeModerator(adminId: number | null, rawUserId: unknown) {
        const userId = parseId(rawUserId);
        const removed = await repo.inTransaction(async (t) => {
          const gone = await repo.removeFeedModerator(userId, t);
          if (gone && adminId !== null) await repo.appendAudit(adminId, "feed_moderator_remove", { userId }, t);
          return gone;
        });
        if (!removed) throw feedNotFound();
        return { userId, removed: true };
      },

      /** Historial de lo que hicieron los moderadores desde la app. */
      async moderationLog(query: { limit?: unknown; offset?: unknown }) {
        const limit = parseLimit(query.limit, 50, 100);
        const offsetRaw = query.offset;
        if (offsetRaw !== undefined && offsetRaw !== "" && (typeof offsetRaw !== "string" || !/^[0-9]{1,6}$/.test(offsetRaw))) {
          throw feedInvalid("offset inválido");
        }
        const offset = offsetRaw ? Number(offsetRaw) : 0;
        const rows = await repo.listModerationLog(limit, offset);
        const users = await repo.findUsers(rows.flatMap((r) => (r.authorUserId === null ? [r.moderatorUserId] : [r.moderatorUserId, r.authorUserId])));
        const lite = (id: number | null) => {
          if (id === null) return null;
          const a = authorView(users.get(id), id);
          return { userId: id, username: a.username, displayName: a.displayName };
        };
        return {
          items: rows.map((r) => ({
            id: r.id,
            source: r.source,
            action: r.action,
            targetType: r.targetType,
            targetId: r.targetId,
            moderator: lite(r.moderatorUserId),
            author: lite(r.authorUserId),
            payload: r.payload,
            createdAt: r.createdAt.toISOString(),
          })),
          limit,
          offset,
        };
      },

      async dismissReport(adminId: number | null, rawId: unknown) {
        const id = parseId(rawId);
        const report = await repo.findReport(id);
        if (!report) throw feedNotFound();
        const at = now();
        const dismissed = await repo.inTransaction(async (t) => {
          const changed = await repo.dismissReport(id, adminId, at, t);
          if (changed && adminId !== null) {
            await repo.appendAudit(adminId, "feed_report_dismiss", { reportId: id, targetType: report.targetType, targetId: report.targetId }, t);
          }
          return changed;
        });
        return { id, dismissed };
      },

      async dismissTarget(adminId: number | null, body: unknown) {
        const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
        if (b.targetType !== "post" && b.targetType !== "comment") {
          throw new FeedError(ERROR_CODES.FEED_INVALID_REPORT, "targetType debe ser post o comment", 400);
        }
        const targetId = parseId(b.targetId);
        const at = now();
        const count = await repo.inTransaction(async (t) => {
          const n = await repo.closeReportsForTarget(b.targetType as string, targetId, "dismissed", adminId, at, t);
          if (n && adminId !== null) {
            await repo.appendAudit(adminId, "feed_report_dismiss_target", { targetType: b.targetType, targetId, count: n }, t);
          }
          return n;
        });
        return { targetType: b.targetType, targetId, dismissed: count };
      },

      async globalPin(adminId: number | null, rawId: unknown, pin: boolean) {
        const id = parseId(rawId);
        const post = await repo.findPost(id);
        if (!post || (pin && (post.status !== CONTENT_STATUS.VISIBLE || !post.authorActive))) throw feedNotFound();
        await repo.inTransaction(async (t) => {
          await repo.lockPins(t, null);
          if (pin) await repo.setGlobalPin(id, now(), t);
          else await repo.clearGlobalPin(id, t);
          if (adminId !== null) await repo.appendAudit(adminId, pin ? "feed_global_pin" : "feed_global_unpin", { postId: id }, t);
        });
        return hydrateOne((await repo.findPost(id)) as PostRow, null);
      },

      async bans(query: { includeLifted?: unknown }) {
        const includeLifted = query.includeLifted === "true" || query.includeLifted === "1";
        const at = now();
        const rows = await repo.listBans(includeLifted, at);
        const users = await repo.findUsers(rows.map((r) => r.userId));
        return rows.map((r) => {
          const a = authorView(users.get(r.userId), r.userId);
          return {
            id: r.id,
            userId: r.userId,
            until: iso(r.until),
            reason: r.reason,
            createdBy: r.createdBy,
            createdAt: r.createdAt.toISOString(),
            liftedAt: iso(r.liftedAt),
            active: !r.liftedAt && (r.until === null || r.until.getTime() > at.getTime()),
            user: { userId: a.userId, username: a.username, displayName: a.displayName },
          };
        });
      },

      async createBan(adminId: number | null, body: unknown) {
        const input = parseBanInput(body);
        if (!(await repo.findUsers([input.userId])).has(input.userId)) throw feedNotFound();
        const at = now();
        const ban = await repo.inTransaction(async (t) => {
          const created = await repo.createBan({ userId: input.userId, until: banUntil(input.days, at), reason: input.reason, createdBy: adminId, now: at }, t);
          if (adminId !== null) {
            await repo.appendAudit(adminId, "feed_ban", { banId: created.id, userId: input.userId, days: input.days, reason: input.reason }, t);
          }
          return created;
        });
        return { ...ban, until: iso(ban.until), createdAt: ban.createdAt.toISOString(), liftedAt: iso(ban.liftedAt) };
      },

      async liftBan(adminId: number | null, rawId: unknown) {
        const id = parseId(rawId);
        if (!(await repo.findBan(id))) throw feedNotFound();
        const at = now();
        const lifted = await repo.inTransaction(async (t) => {
          const row = await repo.liftBan(id, at, t);
          if (row && adminId !== null) await repo.appendAudit(adminId, "feed_ban_lift", { banId: id, userId: row.userId }, t);
          return row;
        });
        const ban = lifted ?? (await repo.findBan(id));
        return ban ? { ...ban, until: iso(ban.until), createdAt: ban.createdAt.toISOString(), liftedAt: iso(ban.liftedAt) } : null;
      },
    },
  };
};

export type IFeedService = ReturnType<typeof FeedService>;
export { encodeCursor };
