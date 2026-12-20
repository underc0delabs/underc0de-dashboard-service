import test from "node:test";
import assert from "node:assert/strict";
import type { BanRow, CommentRow, IFeedRepository, PostRow, ReportRow, UploadRow, UserLite } from "../infrastructure/feedRepository.js";
import { FeedService } from "./feedService.js";
import type { FeedPushEvent } from "./feedNotifier.js";

/**
 * Repositorio en memoria con la misma semántica que el SQL (visibilidad, bloqueos,
 * claimUploads condicional, etc.), para probar las reglas del servicio sin base.
 */
const makeWorld = () => {
  const users = new Map<number, UserLite>();
  const linked = new Set<number>();
  const blocks: Array<[number, number]> = [];
  const friends: Array<[number, number]> = [];
  const posts = new Map<number, PostRow & { hashtags: string[] }>();
  const comments = new Map<number, CommentRow>();
  const uploads = new Map<number, UploadRow>();
  const reports: ReportRow[] = [];
  const bans: BanRow[] = [];
  const mentions: Array<{ postId?: number; commentId?: number; userId: number }> = [];
  const reactions = new Map<string, string>();
  const reactionMeta = new Map<string, { id: number; createdAt: Date }>();
  const audits: Array<{ adminId: number; action: string; payload: Record<string, unknown> }> = [];
  const moderators = new Map<number, { id: number; userId: number; createdBy: number | null; createdAt: Date }>();
  const modLogs: Array<{ id: number; moderatorUserId: number; source: string; action: string; targetType: string; targetId: number; authorUserId: number | null; payload: any; createdAt: Date }> = [];
  let seq = 100;
  let clock = Date.parse("2026-12-13T12:00:00Z");
  const now = () => new Date((clock += 1000));

  const addUser = (id: number, username: string, opts: { linked?: boolean; active?: boolean } = {}) => {
    users.set(id, { id, username, name: username, lastname: null, avatar: null, is_pro: false, status: opts.active ?? true });
    if (opts.linked ?? true) linked.add(id);
  };
  const isBlocked = (a: number, b: number) => blocks.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  const withAuthor = <T extends { authorUserId: number }>(row: T) => ({ ...row, authorActive: users.get(row.authorUserId)?.status === true });
  const sortDesc = (a: PostRow, b: PostRow) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id;

  const repo = {
    inTransaction: async (fn: (t: any) => Promise<any>) => fn({}),
    isActiveUser: async (id: number) => users.get(id)?.status === true,
    hasForumLink: async (id: number) => linked.has(id),
    blockedUserIds: async (id: number) =>
      new Set(blocks.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a))),
    isBlockedBetween: async (a: number, b: number) => isBlocked(a, b),
    findUsers: async (ids: number[]) => new Map(ids.filter((i) => users.has(i)).map((i) => [i, users.get(i)!])),
    findActiveUsersByLowerUsernames: async (names: string[]) =>
      [...users.values()]
        .filter((u) => u.status && (names.includes(u.username.toLowerCase()) || names.includes(u.username.trim().replace(/\s+/g, "_").toLowerCase())))
        .map((u) => ({ userId: u.id, username: u.username })),
    searchUsersByPrefix: async (viewerId: number, prefix: string) =>
      [...users.values()].filter((u) => u.status && u.id !== viewerId && `${u.username} ${u.name}`.toLowerCase().includes(prefix.replace(/\\/g, ""))),
    activeBan: async (userId: number, at: Date) =>
      bans.find((b) => b.userId === userId && !b.liftedAt && (b.until === null || b.until > at)) ?? null,
    findPost: async (id: number) => (posts.has(id) ? withAuthor(posts.get(id)!) : null),
    findPosts: async (ids: number[]) => new Map(ids.filter((i) => posts.has(i)).map((i) => [i, withAuthor(posts.get(i)!)])),
    listVisiblePosts: async (q: any) =>
      [...posts.values()]
        .map(withAuthor)
        .filter((p) => p.status === "visible" && p.authorActive && !isBlocked(q.viewerId, p.authorUserId))
        .filter((p) => q.mode !== "user" || p.authorUserId === q.userId)
        .filter((p) => q.mode !== "hashtag" || (posts.get(p.id)!.hashtags ?? []).includes(q.tag))
        .filter(
          (p) =>
            q.mode !== "friends" ||
            p.authorUserId === q.viewerId ||
            friends.some(([a, b]) => (a === q.viewerId && b === p.authorUserId) || (b === q.viewerId && a === p.authorUserId)),
        )
        .filter((p) => !q.excludeIds.includes(p.id))
        .filter((p) => !q.cursor || p.createdAt < q.cursor.createdAt || (p.createdAt.getTime() === q.cursor.createdAt.getTime() && p.id < q.cursor.id))
        .sort(sortDesc)
        .slice(0, q.limit + 1),
    adminListPosts: async (q: any) => [...posts.values()].map(withAuthor).sort(sortDesc).slice(0, q.limit + 1),
    findGlobalPinned: async () => [...posts.values()].map(withAuthor).find((p) => p.globalPinnedAt) ?? null,
    findProfilePinned: async (userId: number) =>
      [...posts.values()].map(withAuthor).find((p) => p.authorUserId === userId && p.profilePinnedAt) ?? null,
    insertPost: async (input: any) => {
      const id = ++seq;
      posts.set(id, {
        id,
        authorUserId: input.authorUserId,
        body: input.body,
        imageUploadIds: input.uploadIds,
        linkPreviewId: input.linkPreviewId,
        sharedPostId: input.sharedPostId,
        status: "visible",
        profilePinnedAt: null,
        globalPinnedAt: null,
        editedAt: null,
        createdAt: input.now,
        updatedAt: input.now,
        commentCount: 0,
        shareCount: 0,
        authorActive: true,
        hashtags: [],
      });
      return id;
    },
    updatePostContent: async (id: number, input: any) => {
      Object.assign(posts.get(id)!, { body: input.body, imageUploadIds: input.uploadIds, linkPreviewId: input.linkPreviewId, editedAt: input.now });
    },
    setPostStatus: async (id: number, status: string, _now: Date, _t: any, onlyIf?: string) => {
      const p = posts.get(id);
      if (!p || (onlyIf && p.status !== onlyIf)) return false;
      p.status = status;
      if (status !== "visible") Object.assign(p, { profilePinnedAt: null, globalPinnedAt: null });
      return true;
    },
    recomputeShareCount: async (id: number) => {
      posts.get(id)!.shareCount = [...posts.values()].filter((s) => s.sharedPostId === id && s.status === "visible").length;
    },
    recomputeCommentCount: async (id: number) => {
      posts.get(id)!.commentCount = [...comments.values()].filter((c) => c.postId === id && c.status === "visible").length;
    },
    lockPins: async () => undefined,
    setProfilePin: async (userId: number, postId: number | null, at: Date) => {
      for (const p of posts.values()) if (p.authorUserId === userId) p.profilePinnedAt = null;
      if (postId !== null) posts.get(postId)!.profilePinnedAt = at;
    },
    clearProfilePin: async (_u: number, postId: number) => {
      posts.get(postId)!.profilePinnedAt = null;
    },
    setGlobalPin: async (postId: number | null, at: Date) => {
      for (const p of posts.values()) p.globalPinnedAt = null;
      if (postId !== null) posts.get(postId)!.globalPinnedAt = at;
    },
    clearGlobalPin: async (postId: number) => {
      posts.get(postId)!.globalPinnedAt = null;
    },
    insertUpload: async (input: any) => {
      const id = ++seq;
      uploads.set(id, { id, userId: input.userId, url: input.url, width: input.width, height: input.height, imgurDeleteHash: input.deleteHash, postId: null, commentId: null, discardedAt: null });
      return id;
    },
    findUploads: async (ids: number[]) => ids.filter((i) => uploads.has(i)).map((i) => ({ ...uploads.get(i)! })),
    uploadsOfPost: async (postId: number) => [...uploads.values()].filter((u) => u.postId === postId),
    claimUploads: async (ids: number[], userId: number, postId: number) => {
      let n = 0;
      for (const id of ids) {
        const u = uploads.get(id);
        if (u && u.userId === userId && !u.commentId && !u.discardedAt && (u.postId === null || u.postId === postId)) {
          u.postId = postId;
          n += 1;
        }
      }
      return n;
    },
    detachUploads: async (postId: number, keep: number[]) => {
      const out = [...uploads.values()].filter((u) => u.postId === postId && !keep.includes(u.id));
      out.forEach((u) => uploads.delete(u.id));
      return out;
    },
    clearDeleteHash: async () => undefined,
    claimCommentUpload: async (id: number, userId: number, commentId: number) => {
      const u = uploads.get(id);
      if (!u || u.userId !== userId || u.postId !== null || u.commentId || u.discardedAt) return false;
      u.commentId = commentId;
      return true;
    },
    uploadsForComments: async (ids: number[]) =>
      new Map([...uploads.values()].filter((u) => u.commentId && ids.includes(u.commentId) && !u.discardedAt).map((u) => [u.commentId!, { ...u }])),
    detachCommentUploads: async (commentId: number) => {
      const out = [...uploads.values()].filter((u) => u.commentId === commentId && !u.discardedAt);
      out.forEach((u) => Object.assign(u, { commentId: null, discardedAt: new Date() }));
      return out.map((u) => ({ ...u }));
    },
    findPreviews: async () => new Map(),
    replaceHashtags: async (postId: number, tags: string[]) => {
      posts.get(postId)!.hashtags = tags;
    },
    replaceMentions: async (target: any, ids: number[]) => {
      const key = target.postId ? "postId" : "commentId";
      const id = target.postId ?? target.commentId;
      const prev = mentions.filter((m) => (m as any)[key] === id).map((m) => m.userId);
      for (let i = mentions.length - 1; i >= 0; i -= 1) if ((mentions[i] as any)[key] === id) mentions.splice(i, 1);
      ids.forEach((userId) => mentions.push({ [key]: id, userId }));
      return prev;
    },
    mentionsFor: async (kind: string, ids: number[]) => {
      const key = kind === "post" ? "postId" : "commentId";
      const out = new Map<number, Array<{ userId: number; username: string }>>();
      for (const m of mentions) {
        const id = (m as any)[key];
        if (!ids.includes(id)) continue;
        out.set(id, [...(out.get(id) ?? []), { userId: m.userId, username: users.get(m.userId)!.username.trim().replace(/\s+/g, "_") }]);
      }
      return out;
    },
    reactionCounts: async (ids: number[]) => {
      const out = new Map<number, Record<string, number>>();
      for (const [k, r] of reactions) {
        const postId = Number(k.split(":")[0]);
        if (!ids.includes(postId)) continue;
        const c = out.get(postId) ?? {};
        c[r] = (c[r] ?? 0) + 1;
        out.set(postId, c);
      }
      return out;
    },
    myReactions: async (ids: number[], userId: number) =>
      new Map(ids.filter((i) => reactions.has(`${i}:${userId}`)).map((i) => [i, reactions.get(`${i}:${userId}`)!])),
    setReaction: async (postId: number, userId: number, r: string, at: Date) => {
      const key = `${postId}:${userId}`;
      reactions.set(key, r);
      reactionMeta.set(key, { id: reactionMeta.get(key)?.id ?? ++seq, createdAt: at });
    },
    deleteReaction: async (postId: number, userId: number) => {
      reactions.delete(`${postId}:${userId}`);
      reactionMeta.delete(`${postId}:${userId}`);
    },
    listReactors: async (q: any) =>
      [...reactions.entries()]
        .map(([k, reaction]) => {
          const [postId, userId] = k.split(":").map(Number);
          return { postId, userId, reaction, ...reactionMeta.get(k)! };
        })
        .filter((r) => r.postId === q.postId && users.get(r.userId)?.status === true && !isBlocked(q.viewerId, r.userId))
        .filter((r) => !q.reaction || r.reaction === q.reaction)
        .filter(
          (r) =>
            !q.cursor ||
            r.createdAt.getTime() < q.cursor.createdAt.getTime() ||
            (r.createdAt.getTime() === q.cursor.createdAt.getTime() && r.id < q.cursor.id),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
        .slice(0, q.limit + 1)
        .map(({ id, userId, reaction, createdAt }) => ({ id, userId, reaction, createdAt })),
    findComment: async (id: number) => (comments.has(id) ? withAuthor(comments.get(id)!) : null),
    findComments: async (ids: number[]) => new Map(ids.filter((i) => comments.has(i)).map((i) => [i, withAuthor(comments.get(i)!)])),
    insertComment: async (input: any) => {
      const id = ++seq;
      comments.set(id, { id, ...input, status: "visible", editedAt: null, createdAt: input.now, updatedAt: input.now, authorActive: true });
      return id;
    },
    updateCommentBody: async (id: number, body: string) => {
      comments.get(id)!.body = body;
    },
    setCommentStatus: async (id: number, status: string, _n: Date, _t: any, onlyIf?: string) => {
      const c = comments.get(id);
      if (!c || (onlyIf && c.status !== onlyIf)) return false;
      c.status = status;
      return true;
    },
    listVisibleComments: async (q: any) =>
      [...comments.values()]
        .map(withAuthor)
        .filter((c) => c.status === "visible" && !isBlocked(q.viewerId, c.authorUserId))
        .filter((c) => (q.parentCommentId ? c.parentCommentId === q.parentCommentId : c.postId === q.postId && c.parentCommentId === null))
        .slice(0, q.limit + 1),
    repliesPreview: async () => ({ replies: [], counts: new Map() }),
    findReport: async (id: number) => reports.find((r) => r.id === id) ?? null,
    insertReport: async (input: any) => {
      if (reports.some((r) => r.reporterUserId === input.reporterUserId && r.targetType === input.targetType && r.targetId === input.targetId)) return false;
      reports.push({ id: ++seq, ...input, status: "open", resolvedBy: null, resolvedAt: null, createdAt: input.now });
      return true;
    },
    countOpenReporters: async (type: string, id: number) =>
      new Set(reports.filter((r) => r.targetType === type && r.targetId === id && r.status === "open").map((r) => r.reporterUserId)).size,
    closeReportsForTarget: async (type: string, id: number, status: string) => {
      const open = reports.filter((r) => r.targetType === type && r.targetId === id && r.status === "open");
      open.forEach((r) => (r.status = status));
      return open.length;
    },
    appendAudit: async (adminId: number, action: string, payload: Record<string, unknown>) => {
      audits.push({ adminId, action, payload });
    },
    isFeedModerator: async (id: number) => moderators.has(id),
    listFeedModerators: async () => [...moderators.values()],
    addFeedModerator: async (input: { userId: number; createdBy: number | null; now: Date }) => {
      if (moderators.has(input.userId)) return false;
      moderators.set(input.userId, { id: ++seq, userId: input.userId, createdBy: input.createdBy, createdAt: input.now });
      return true;
    },
    removeFeedModerator: async (userId: number) => moderators.delete(userId),
    findUserIdByUsername: async (name: string) => {
      const found = [...users.values()].filter((u) => u.username.toLowerCase() === name.toLowerCase());
      return found.length === 1 ? found[0].id : null;
    },
    appendModerationLog: async (input: any) => {
      modLogs.push({ id: ++seq, source: "app", moderatorUserId: input.moderatorUserId, action: input.action, targetType: input.targetType, targetId: input.targetId, authorUserId: input.authorUserId, payload: input.payload, createdAt: input.now });
    },
    listModerationLog: async (limit: number, offset: number) => [...modLogs].reverse().slice(offset, offset + limit),
    reportedTargets: async (status: string) => {
      const seen = new Map<string, { targetType: string; targetId: number }>();
      for (const r of [...reports].reverse()) if (r.status === status) seen.set(`${r.targetType}:${r.targetId}`, { targetType: r.targetType, targetId: r.targetId });
      return [...seen.values()];
    },
    reportsForTargets: async (status: string, targets: Array<{ targetType: string; targetId: number }>) =>
      reports.filter((r) => r.status === status && targets.some((t) => t.targetType === r.targetType && t.targetId === r.targetId)),
    openReportsSummary: async (limit: number) => {
      const open = reports.filter((r) => r.status === "open");
      return {
        openTargets: new Set(open.map((r) => `${r.targetType}:${r.targetId}`)).size,
        openReports: open.length,
        latest: [...open].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id).slice(0, limit),
      };
    },
  };

  const pushes: FeedPushEvent[] = [];
  const service = FeedService({
    repo: repo as unknown as IFeedRepository,
    previews: { getStored: async () => null },
    imgur: { isConfigured: () => true, upload: async () => ({ url: "https://i.imgur.com/AbCdE12.jpg", deleteHash: "abcdefgh", width: 10, height: 10 }), remove: async () => true },
    notifier: { notify: (events: FeedPushEvent[]) => pushes.push(...events), send: async () => true },
    now,
    logger: { warn: () => undefined },
  });
  return { service, addUser, users, linked, blocks, friends, posts, comments, uploads, reports, bans, pushes, repo, audits, moderators, modLogs };
};

const code = (c: string, status?: number) => (e: any) => e.code === c && (status === undefined || e.status === status);

test("escribir exige vínculo con el foro y no estar suspendido (403 con until)", async () => {
  const w = makeWorld();
  w.addUser(1, "ana", { linked: false });
  w.addUser(2, "beto");
  await assert.rejects(w.service.createPost(1, { body: "hola" }), code("UC-FEED-401", 403));
  const until = new Date("2027-01-01T00:00:00Z");
  w.bans.push({ id: 1, userId: 2, until, reason: "spam", createdBy: 1, createdAt: new Date(), liftedAt: null });
  await assert.rejects(w.service.createPost(2, { body: "hola" }), (e: any) => e.code === "UC-FEED-403" && e.extra.until === until.toISOString());
  // Leer sí puede.
  assert.deepEqual((await w.service.feed(1, {})).items, []);
});

test("editar o borrar lo ajeno es 404; lo oculto no lo ve nadie", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const post = await w.service.createPost(1, { body: "mío" });
  assert.equal(post.canEdit, true);
  await assert.rejects(w.service.editPost(2, String(post.id), { body: "x" }), code("UC-FEED-404", 404));
  await assert.rejects(w.service.deletePost(2, String(post.id)), code("UC-FEED-404", 404));
  await assert.rejects(w.service.pin(2, String(post.id)), code("UC-FEED-404", 404));
  const asOther = await w.service.getPost(2, String(post.id));
  assert.equal(asOther.canEdit, false);
  w.posts.get(post.id)!.status = "hidden_admin";
  await assert.rejects(w.service.getPost(2, String(post.id)), code("UC-FEED-404"));
  await assert.rejects(w.service.getPost(1, String(post.id)), code("UC-FEED-404"), "ni el autor");
});

test("bloqueos: no se ve, no se comenta ni se reacciona", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const post = await w.service.createPost(1, { body: "hola" });
  w.blocks.push([1, 2]);
  assert.deepEqual((await w.service.feed(2, {})).items, []);
  await assert.rejects(w.service.getPost(2, String(post.id)), code("UC-FEED-404"));
  await assert.rejects(w.service.createComment(2, String(post.id), { body: "x" }), code("UC-FEED-404"));
  await assert.rejects(w.service.react(2, String(post.id), { reaction: "up" }), code("UC-FEED-404"));
  assert.deepEqual((await w.service.userPosts(2, "1", {})).items, []);
});

test("compartir un compartido comparte el original; no se comparte lo propio", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  w.addUser(3, "caro");
  const original = await w.service.createPost(1, { body: "original" });
  await assert.rejects(w.service.createPost(1, { body: "", sharedPostId: original.id }), code("UC-FEED-007"));
  const share = await w.service.createPost(2, { body: "", sharedPostId: original.id });
  assert.equal((share.sharedPost as any).id, original.id);
  assert.equal((share.sharedPost as any).sharedPost, null);
  const shareOfShare = await w.service.createPost(3, { body: "mirá", sharedPostId: share.id });
  assert.equal((shareOfShare.sharedPost as any).id, original.id);
  assert.equal(w.posts.get(original.id)!.shareCount, 2);
  assert.ok(w.pushes.some((p) => p.type === "feed_share" && p.recipientUserId === 1));
  // Si el original desaparece, el compartido lo muestra como no disponible.
  w.posts.get(original.id)!.status = "deleted";
  const after = await w.service.getPost(3, String(share.id));
  assert.deepEqual(after.sharedPost, { id: original.id, unavailable: true });
});

test("solo se usan uploads propios y sin usar", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 0, 10, 0, 0, 0, 10]), Buffer.alloc(9)]);
  const up = await w.service.uploadImage(1, { buffer: png, size: png.length });
  await assert.rejects(w.service.uploadImage(1, { buffer: Buffer.from("<svg/>"), size: 6 }), code("UC-FEED-004"));
  await assert.rejects(w.service.createPost(2, { body: "robo", uploadIds: [up.uploadId] }), code("UC-FEED-006"));
  const post = await w.service.createPost(1, { body: "", uploadIds: [up.uploadId] });
  assert.equal(post.images.length, 1);
  assert.equal(post.images[0].uploadId, up.uploadId);
  // Editar sin uploadIds conserva las imágenes; con uploadIds acepta las ya adjuntas + nuevas propias.
  const kept = await w.service.editPost(1, String(post.id), { body: "con texto" });
  assert.deepEqual(kept.images.map((i) => i.uploadId), [up.uploadId]);
  const up2 = await w.service.uploadImage(1, { buffer: png, size: png.length });
  const both = await w.service.editPost(1, String(post.id), { body: "dos", uploadIds: [up.uploadId, up2.uploadId] });
  assert.deepEqual(both.images.map((i) => i.uploadId), [up.uploadId, up2.uploadId]);
  const one = await w.service.editPost(1, String(post.id), { body: "una", uploadIds: [up2.uploadId] });
  assert.deepEqual(one.images.map((i) => i.uploadId), [up2.uploadId]);
  assert.equal(w.uploads.has(up.uploadId), false, "la quitada se suelta (y se borra de Imgur en segundo plano)");
  await assert.rejects(w.service.createPost(1, { body: "otra", uploadIds: [up.uploadId] }), code("UC-FEED-006"), "ya usada");
});

test("auto-oculto con 3 reportantes distintos; reportar dos veces no suma; no se reporta lo propio", async () => {
  const w = makeWorld();
  [1, 2, 3, 4].forEach((id) => w.addUser(id, `u${id}`));
  const post = await w.service.createPost(1, { body: "spam" });
  await assert.rejects(w.service.report(1, { targetType: "post", targetId: post.id, reason: "spam" }), code("UC-FEED-010"));
  assert.equal(await w.service.report(2, { targetType: "post", targetId: post.id, reason: "spam" }), true);
  assert.equal(await w.service.report(2, { targetType: "post", targetId: post.id, reason: "spam" }), false);
  await w.service.report(3, { targetType: "post", targetId: post.id, reason: "abuso" });
  assert.equal(w.posts.get(post.id)!.status, "visible");
  await w.service.report(4, { targetType: "post", targetId: post.id, reason: "otro", note: "feo" });
  assert.equal(w.posts.get(post.id)!.status, "hidden_auto");
  await assert.rejects(w.service.getPost(2, String(post.id)), code("UC-FEED-404"));
  // El admin lo restaura y los reportes quedan descartados.
  const restored = await w.service.admin.setPostStatus(9, String(post.id), "restore");
  assert.equal(restored.status, "visible");
  assert.ok(w.reports.every((r) => r.status === "dismissed"));
  await w.service.admin.setPostStatus(9, String(post.id), "delete");
  await assert.rejects(w.service.admin.setPostStatus(9, String(post.id), "restore"), code("UC-FEED-409", 409));
});

test("fijar en el perfil: una por autor, va primera en su perfil y fijar otra desfija la anterior", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const a = await w.service.createPost(1, { body: "a" });
  const b = await w.service.createPost(1, { body: "b" });
  await w.service.createPost(1, { body: "c" });
  assert.equal((await w.service.pin(1, String(a.id))).pinned, "profile");
  let list = await w.service.userPosts(2, "1", {});
  assert.deepEqual(list.items.map((p) => p.id)[0], a.id);
  assert.equal(list.items.filter((p) => p.id === a.id).length, 1);
  await w.service.pin(1, String(b.id));
  assert.equal(w.posts.get(a.id)!.profilePinnedAt, null);
  list = await w.service.userPosts(2, "1", {});
  assert.equal(list.items[0].id, b.id);
  // Global: primera en el feed, una sola a la vez.
  await w.service.admin.globalPin(9, String(a.id), true);
  await w.service.admin.globalPin(9, String(b.id), true);
  const feed = await w.service.feed(2, {});
  assert.equal(feed.items[0].id, b.id);
  assert.equal(feed.items[0].pinned, "global");
  assert.equal(feed.items.filter((p) => p.id === b.id).length, 1);
  assert.equal([...w.posts.values()].filter((p) => p.globalPinnedAt).length, 1);
});

test("comentarios: responder a una respuesta cuelga del primer nivel; borra el autor del post", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  w.addUser(3, "caro");
  const post = await w.service.createPost(1, { body: "hola" });
  const c1 = await w.service.createComment(2, String(post.id), { body: "primero @caro" });
  const r1 = await w.service.createComment(3, String(post.id), { body: "resp", parentCommentId: c1.id });
  const r2 = await w.service.createComment(1, String(post.id), { body: "resp2", parentCommentId: r1.id });
  assert.equal(r1.parentCommentId, c1.id);
  assert.equal(r2.parentCommentId, c1.id);
  assert.equal(w.posts.get(post.id)!.commentCount, 3);
  assert.deepEqual(c1.mentions, [{ username: "caro", userId: 3 }]);
  assert.ok(w.pushes.some((p) => p.type === "feed_comment" && p.recipientUserId === 1));
  assert.ok(w.pushes.some((p) => p.type === "feed_reply" && p.recipientUserId === 2));
  assert.ok(w.pushes.some((p) => p.type === "feed_mention" && p.recipientUserId === 3));
  await assert.rejects(w.service.editComment(1, String(c1.id), { body: "x" }), code("UC-FEED-404"), "editar: solo su autor");
  await assert.rejects(w.service.deleteComment(3, String(c1.id)), code("UC-FEED-404"));
  await w.service.deleteComment(1, String(c1.id));
  assert.equal(w.comments.get(c1.id)!.status, "deleted");
});

test("menciones al editar: solo se avisa a los nuevos", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  w.addUser(3, "caro");
  const post = await w.service.createPost(1, { body: "hola @beto @ana" });
  assert.deepEqual(post.mentions, [{ username: "beto", userId: 2 }], "no se menciona a uno mismo");
  w.pushes.length = 0;
  const edited = await w.service.editPost(1, String(post.id), { body: "hola @beto y @caro #CTF" });
  assert.ok(edited.editedAt);
  assert.deepEqual(w.pushes.map((p) => p.recipientUserId), [3]);
  assert.deepEqual(w.posts.get(post.id)!.hashtags, ["ctf"]);
  assert.equal((await w.service.hashtagPosts(2, "#CTF", {})).items.length, 1);
});

test("reacciones: una por persona, cambiarla la reemplaza", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const post = await w.service.createPost(1, { body: "hola" });
  const zero = { up: 0, fire: 0, wow: 0, ok: 0, heart: 0, laugh: 0, oh: 0, sad: 0, angry: 0, clap: 0 };
  assert.deepEqual(await w.service.react(2, String(post.id), { reaction: "up" }), { counts: { ...zero, up: 1 }, mine: "up" });
  assert.deepEqual(await w.service.react(2, String(post.id), { reaction: "fire" }), { counts: { ...zero, fire: 1 }, mine: "fire" });
  assert.deepEqual(await w.service.react(2, String(post.id), { reaction: "laugh" }), { counts: { ...zero, laugh: 1 }, mine: "laugh" });
  assert.deepEqual(await w.service.unreact(2, String(post.id)), { counts: zero, mine: null });
  await assert.rejects(w.service.react(2, String(post.id), { reaction: "love" }), code("UC-FEED-008"));
});

test("reacciones: un pedido como el de la app 4.1.0 (up) sigue andando y las claves viejas siguen en la respuesta", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  w.addUser(3, "caro");
  const post = await w.service.createPost(1, { body: "hola" });
  await w.service.react(3, String(post.id), { reaction: "heart" });
  const r = await w.service.react(2, String(post.id), { reaction: "up" });
  assert.equal(r.mine, "up");
  for (const k of ["up", "fire", "wow", "ok"]) assert.equal(typeof (r.counts as any)[k], "number");
  assert.equal((r.counts as any).heart, 1);
  const feed = await w.service.feed(2, {});
  assert.equal(feed.items[0].reactions.counts.heart, 1);
  assert.equal(feed.items[0].reactions.mine, "up");
});

test("reacciones: una clave rara en la base no se devuelve", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const post = await w.service.createPost(1, { body: "hola" });
  await w.repo.setReaction(post.id, 2, "<script>", new Date());
  const view = await w.service.getPost(2, String(post.id));
  assert.equal(view.reactions.mine, null);
  assert.ok(!JSON.stringify(view).includes("<script>"));
});

test("quién reaccionó: más reciente primero, filtro, paginado, sin bloqueados ni inactivos", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  w.addUser(3, "caro");
  w.addUser(4, "dani");
  w.addUser(5, "eli");
  const post = await w.service.createPost(1, { body: "hola" });
  const id = String(post.id);
  await w.service.react(2, id, { reaction: "up" });
  await w.service.react(3, id, { reaction: "heart" });
  await w.service.react(4, id, { reaction: "heart" });
  await w.service.react(5, id, { reaction: "clap" });
  w.blocks.push([1, 4]);
  w.users.get(5)!.status = false;

  const all = await w.service.reactors(1, id, {});
  assert.deepEqual(all.items.map((i) => [i.user.userId, i.reaction]), [[3, "heart"], [2, "up"]]);
  assert.equal(all.nextCursor, null);
  const keys = Object.keys(all.items[0].user).sort();
  assert.deepEqual(keys, ["avatar", "displayName", "handle", "isPro", "userId", "username"], "solo datos públicos");

  const onlyHeart = await w.service.reactors(2, id, { reaction: "heart" });
  assert.deepEqual(onlyHeart.items.map((i) => i.user.userId), [4, 3]);

  const p1 = await w.service.reactors(2, id, { limit: "1" });
  assert.equal(p1.items.length, 1);
  assert.ok(p1.nextCursor);
  const p2 = await w.service.reactors(2, id, { limit: "1", cursor: p1.nextCursor! });
  assert.notEqual(p2.items[0].user.userId, p1.items[0].user.userId);

  await assert.rejects(w.service.reactors(2, id, { reaction: "love" }), code("UC-FEED-008"));
  await assert.rejects(w.service.reactors(4, id, {}), code("UC-FEED-404"), "bloqueado por el autor: no ve la publicación");
  await assert.rejects(w.service.reactors(2, "999999", {}), code("UC-FEED-404"));
});

test("la API nunca devuelve el deletehash", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 0, 10, 0, 0, 0, 10]), Buffer.alloc(9)]);
  const up = await w.service.uploadImage(1, { buffer: png, size: png.length });
  const post = await w.service.createPost(1, { body: "x", uploadIds: [up.uploadId] });
  const json = JSON.stringify([up, post, await w.service.admin.posts({})]);
  assert.ok(!json.includes("abcdefgh"));
  assert.ok(!/deletehash/i.test(json));
});

test("admin: edita publicaciones y comentarios ajenos, solo quita imágenes, queda auditado y sin push", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 0, 10, 0, 0, 0, 10]), Buffer.alloc(9)]);
  const up = await w.service.uploadImage(1, { buffer: png, size: png.length });
  const post = await w.service.createPost(1, { body: "texto con insulto", uploadIds: [up.uploadId] });
  const pushesBefore = w.pushes.length;
  const edited = await w.service.admin.editPost(9, String(post.id), { body: "texto moderado @beto #tema" });
  assert.equal(edited.body, "texto moderado @beto #tema");
  assert.equal(edited.images.length, 1, "si no manda uploadIds, las imágenes quedan");
  assert.equal(w.pushes.length, pushesBefore, "editar desde el panel no manda push de mención");
  assert.equal(w.audits.at(-1)!.action, "feed_post_edit");
  assert.equal(w.audits.at(-1)!.payload.previousBody, "texto con insulto");
  await assert.rejects(w.service.admin.editPost(9, String(post.id), { body: "x", uploadIds: [999] }), (e: any) => e.status === 400);
  const noImg = await w.service.admin.editPost(9, String(post.id), { body: "sin imagen", uploadIds: [] });
  assert.equal(noImg.images.length, 0);
  await assert.rejects(w.service.admin.editPost(9, String(post.id), { body: "", uploadIds: [] }), (e: any) => e.status === 400);

  const comment = await w.service.createComment(2, String(post.id), { body: "comentario feo" });
  const ec = await w.service.admin.editComment(9, String(comment.id), { body: "comentario corregido" });
  assert.equal(ec.body, "comentario corregido");
  assert.equal(w.audits.at(-1)!.action, "feed_comment_edit");
  await assert.rejects(w.service.admin.editComment(9, String(comment.id), { body: "" }), (e: any) => e.status === 400);

  await w.service.admin.setPostStatus(9, String(post.id), "delete");
  await assert.rejects(w.service.admin.editPost(9, String(post.id), { body: "y" }), code("UC-FEED-409", 409));
  await assert.rejects(w.service.admin.editPost(9, "999999", { body: "y" }), code("UC-FEED-404", 404));
});

test("admin: resumen de denuncias abiertas para la campana del panel", async () => {
  const w = makeWorld();
  [1, 2, 3].forEach((id) => w.addUser(id, `u${id}`));
  assert.deepEqual(await w.service.admin.reportsSummary(), { openTargets: 0, openReports: 0, lastReportAt: null, latest: [] });
  const post = await w.service.createPost(1, { body: "x".repeat(200) });
  const comment = await w.service.createComment(1, String(post.id), { body: "comentario" });
  await w.service.report(2, { targetType: "post", targetId: post.id, reason: "spam" });
  await w.service.report(3, { targetType: "post", targetId: post.id, reason: "abuso" });
  await w.service.report(2, { targetType: "comment", targetId: comment.id, reason: "otro" });
  const s = await w.service.admin.reportsSummary();
  assert.equal(s.openTargets, 2);
  assert.equal(s.openReports, 3);
  assert.equal(s.latest[0].targetType, "comment");
  assert.equal(s.latest[0].snippet, "comentario");
  assert.equal(s.latest[0].reporter?.username, "u2");
  assert.ok(s.latest[1].snippet.length <= 90 && s.latest[1].snippet.endsWith("…"));
  await w.service.admin.setPostStatus(9, String(post.id), "hide");
  assert.equal((await w.service.admin.reportsSummary()).openReports, 1, "al moderar se cierran sus denuncias");
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.from([0, 0, 0, 10, 0, 0, 0, 10]), Buffer.alloc(9)]);

test("comentarios con imagen: texto opcional, una imagen propia y sin usar, se lista con la imagen", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const post = await w.service.createPost(1, { body: "hola" });
  const up = await w.service.uploadImage(2, { buffer: PNG, size: PNG.length });
  await assert.rejects(w.service.createComment(2, String(post.id), { body: "" }), code("UC-FEED-001"), "vacío sin imagen no");
  await assert.rejects(w.service.createComment(2, String(post.id), { body: "x", uploadId: String(up.uploadId) }), code("UC-FEED-006"), "uploadId solo número");
  await assert.rejects(w.service.createComment(2, String(post.id), { body: "x", uploadId: [up.uploadId] }), code("UC-FEED-006"));
  await assert.rejects(w.service.createComment(1, String(post.id), { body: "robo", uploadId: up.uploadId }), code("UC-FEED-006"), "upload ajeno (IDOR)");
  await assert.rejects(w.service.createComment(2, String(post.id), { body: "x", uploadId: 999999 }), code("UC-FEED-006"), "inexistente");
  const c = await w.service.createComment(2, String(post.id), { uploadId: up.uploadId });
  assert.equal(c.body, "");
  assert.deepEqual(c.image, { uploadId: up.uploadId, url: up.url, width: up.width, height: up.height });
  assert.equal(w.uploads.get(up.uploadId)!.commentId, c.id);
  // Ya usada: ni en otro comentario ni en una publicación.
  await assert.rejects(w.service.createComment(2, String(post.id), { body: "otra", uploadId: up.uploadId }), code("UC-FEED-006"));
  await assert.rejects(w.service.createPost(2, { body: "otra", uploadIds: [up.uploadId] }), code("UC-FEED-006"));
  // La de una publicación tampoco se puede usar en un comentario.
  const up2 = await w.service.uploadImage(1, { buffer: PNG, size: PNG.length });
  await w.service.createPost(1, { body: "", uploadIds: [up2.uploadId] });
  await assert.rejects(w.service.createComment(1, String(post.id), { body: "x", uploadId: up2.uploadId }), code("UC-FEED-006"));
  // Respuesta con imagen.
  const up3 = await w.service.uploadImage(1, { buffer: PNG, size: PNG.length });
  const r = await w.service.createComment(1, String(post.id), { body: "mirá", uploadId: up3.uploadId, parentCommentId: c.id });
  assert.equal(r.image?.uploadId, up3.uploadId);
  const list = await w.service.comments(2, String(post.id), {});
  assert.equal(list.items[0].image?.uploadId, up.uploadId);
  const sinImagen = await w.service.createComment(2, String(post.id), { body: "solo texto" });
  assert.equal(sinImagen.image, null, "app vieja: solo texto sigue andando");
  assert.ok(!JSON.stringify([c, r, list]).includes("abcdefgh"), "nunca el deletehash");
});

test("comentario con imagen: carrera por el mismo upload, gana uno solo", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const post = await w.service.createPost(1, { body: "hola" });
  const up = await w.service.uploadImage(2, { buffer: PNG, size: PNG.length });
  const results = await Promise.allSettled([
    w.service.createComment(2, String(post.id), { body: "a", uploadId: up.uploadId }),
    w.service.createComment(2, String(post.id), { body: "b", uploadId: up.uploadId }),
    w.service.createPost(2, { body: "c", uploadIds: [up.uploadId] }),
  ]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
});

test("editar y borrar comentarios con imagen; moderación la ve y la quita", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  const post = await w.service.createPost(1, { body: "hola" });
  const up = await w.service.uploadImage(2, { buffer: PNG, size: PNG.length });
  const c = await w.service.createComment(2, String(post.id), { body: "con foto", uploadId: up.uploadId });
  const edited = await w.service.editComment(2, String(c.id), { body: "" });
  assert.equal(edited.body, "");
  assert.equal(edited.image?.uploadId, up.uploadId, "editar no toca la imagen");
  const plain = await w.service.createComment(2, String(post.id), { body: "texto" });
  await assert.rejects(w.service.editComment(2, String(plain.id), { body: "" }), code("UC-FEED-001"));

  // Panel: la ve en el listado de denuncias y la puede quitar (auditado).
  await w.service.report(1, { targetType: "comment", targetId: c.id, reason: "abuso" });
  const reports = await w.service.admin.reports({});
  assert.equal((reports.items[0].content as any).image.uploadId, up.uploadId);
  assert.equal((await w.service.admin.reportsSummary()).latest[0].snippet, "(imagen)");
  await assert.rejects(w.service.admin.editComment(9, String(c.id), { body: "", removeImage: true }), code("UC-FEED-001"));
  await assert.rejects(w.service.admin.editComment(9, String(c.id), { body: "x", removeImage: "si" }), code("UC-FEED-001"));
  const mod = await w.service.admin.editComment(9, String(c.id), { body: "imagen quitada por moderación", removeImage: true });
  assert.equal(mod.image, null);
  assert.ok(w.uploads.get(up.uploadId)!.discardedAt, "queda en cola para borrarse de Imgur");
  assert.deepEqual(w.audits.at(-1)!.payload.removedUploadIds, [up.uploadId]);

  // Borrar (autor del post) suelta la imagen.
  const up2 = await w.service.uploadImage(2, { buffer: PNG, size: PNG.length });
  const c2 = await w.service.createComment(2, String(post.id), { uploadId: up2.uploadId });
  await w.service.deleteComment(1, String(c2.id));
  assert.equal(w.uploads.get(up2.uploadId)!.commentId, null);
  assert.ok(w.uploads.get(up2.uploadId)!.discardedAt);
  // Borrar desde el panel también.
  const up3 = await w.service.uploadImage(2, { buffer: PNG, size: PNG.length });
  const c3 = await w.service.createComment(2, String(post.id), { uploadId: up3.uploadId });
  await w.service.admin.setCommentStatus(9, String(c3.id), "hide");
  assert.equal(w.uploads.get(up3.uploadId)!.discardedAt, null, "ocultar no borra la imagen (se puede restaurar)");
  await w.service.admin.setCommentStatus(9, String(c3.id), "delete");
  assert.ok(w.uploads.get(up3.uploadId)!.discardedAt);
});

test("avisos de respuestas: autor del comentario, de la respuesta y del post, sin duplicar ni auto-aviso", async () => {
  const w = makeWorld();
  w.addUser(1, "ana");
  w.addUser(2, "beto");
  w.addUser(3, "caro");
  const post = await w.service.createPost(1, { body: "hola" });
  const c1 = await w.service.createComment(2, String(post.id), { body: "primero" });
  const r1 = await w.service.createComment(3, String(post.id), { body: "resp", parentCommentId: c1.id });
  w.pushes.length = 0;
  // ana (autora del post) responde a la respuesta de caro: avisa a beto y a caro, no a ana.
  await w.service.createComment(1, String(post.id), { body: "dale", parentCommentId: r1.id });
  assert.deepEqual(w.pushes.map((p) => `${p.type}:${p.recipientUserId}`).sort(), ["feed_reply:2", "feed_reply:3"]);
  w.pushes.length = 0;
  // caro responde a beto: feed_reply a beto + feed_comment a ana (autora del post).
  const up = await w.service.uploadImage(3, { buffer: PNG, size: PNG.length });
  await w.service.createComment(3, String(post.id), { uploadId: up.uploadId, parentCommentId: c1.id });
  assert.deepEqual(w.pushes.map((p) => `${p.type}:${p.recipientUserId}`).sort(), ["feed_comment:1", "feed_reply:2"]);
  assert.ok(w.pushes.every((p) => p.imageOnly === true));
  w.pushes.length = 0;
  // beto responde a su propio comentario en el post de ana: solo ana.
  await w.service.createComment(2, String(post.id), { body: "agrego", parentCommentId: c1.id });
  assert.deepEqual(w.pushes.map((p) => `${p.type}:${p.recipientUserId}`), ["feed_comment:1"]);
});

test("menciones por handle: usuarios con espacios se mencionan con _; en comentarios y respuestas; sin auto-mención ni bloqueados", async () => {
  const w = makeWorld();
  w.addUser(1, "ANTRAX");
  w.addUser(2, "Enzo aosa");
  w.addUser(3, "caro");
  w.addUser(4, "bloqueado");
  w.blocks.push([1, 4]);
  const post = await w.service.createPost(3, { body: "hola @antrax y @Enzo_aosa." });
  assert.deepEqual(post.mentions, [{ username: "ANTRAX", userId: 1 }, { username: "Enzo_aosa", userId: 2 }]);
  assert.deepEqual(w.pushes.filter((p) => p.type === "feed_mention").map((p) => p.recipientUserId).sort(), [1, 2]);
  w.pushes.length = 0;
  const c = await w.service.createComment(1, String(post.id), { body: "@ANTRAX @enzo_AOSA @bloqueado mirá" });
  assert.deepEqual(c.mentions.map((m) => m.userId), [2], "sin auto-mención ni bloqueados");
  assert.ok(w.pushes.some((p) => p.type === "feed_mention" && p.recipientUserId === 2 && p.where === "comment"));
  w.pushes.length = 0;
  const r = await w.service.createComment(2, String(post.id), { body: "@caro te leo", parentCommentId: c.id });
  // caro es la autora del post: ya le llega feed_comment, no se duplica con feed_mention.
  assert.deepEqual(r.mentions, [{ username: "caro", userId: 3 }]);
  assert.deepEqual(w.pushes.filter((p) => p.recipientUserId === 3).map((p) => p.type), ["feed_comment"]);
  assert.equal(c.author.handle, "ANTRAX");
  const found = await w.service.searchUsers(3, "enzo");
  assert.deepEqual(found, [{ userId: 2, username: "Enzo_aosa", handle: "Enzo_aosa", displayName: "Enzo aosa", avatar: null }]);
  assert.ok(!JSON.stringify(found).includes("@"), "nada de emails");
});

// ---------------- moderadores del feed (app) ----------------

const modWorld = async () => {
  const w = makeWorld();
  w.addUser(1, "ANTRAX");
  w.addUser(2, "beto");
  w.addUser(3, "carla");
  w.addUser(4, "dani");
  await w.service.admin.addModerator(7, { userId: 1 });
  const post = await w.service.createPost(2, { body: "post de beto" });
  const comment = await w.service.createComment(3, String(post.id), { body: "comentario de carla" });
  return { w, post, comment };
};

test("moderación app: un usuario común recibe 403 UC-FEED-014 en todas las acciones y no cambia nada", async () => {
  const { w, post, comment } = await modWorld();
  for (const call of [
    () => w.service.mod.editPost(3, String(post.id), { body: "hackeado" }),
    () => w.service.mod.deletePost(3, String(post.id)),
    () => w.service.mod.editComment(2, String(comment.id), { body: "hackeado" }),
    () => w.service.mod.deleteComment(4, String(comment.id)),
  ]) {
    await assert.rejects(call(), code("UC-FEED-014", 403));
  }
  assert.equal(w.posts.get(post.id)!.body, "post de beto");
  assert.equal(w.posts.get(post.id)!.status, "visible");
  assert.equal(w.comments.get(comment.id)!.body, "comentario de carla");
  assert.equal(w.comments.get(comment.id)!.status, "visible");
  assert.equal(w.modLogs.length, 0);
  assert.deepEqual(await w.service.viewerInfo(3), { canModerate: false });
  assert.equal((await w.service.feed(3, {})).viewer.canModerate, false);
});

test("moderación app: el moderador edita y borra lo ajeno; queda en su log con origen app y sin push", async () => {
  const { w, post, comment } = await modWorld();
  assert.deepEqual(await w.service.viewerInfo(1), { canModerate: true });
  assert.equal((await w.service.feed(1, {})).viewer.canModerate, true);
  const pushes = w.pushes.length;
  const edited = await w.service.mod.editPost(1, String(post.id), { body: "moderado @carla" });
  assert.equal(edited.body, "moderado @carla");
  assert.equal(edited.canEdit, false, "la vista es la del moderador, no la del admin");
  assert.equal((edited as any).status, undefined, "no se filtran campos del panel");
  assert.equal(w.pushes.length, pushes, "editar moderando no avisa a mencionados");
  const log = w.modLogs.at(-1)!;
  assert.deepEqual([log.moderatorUserId, log.source, log.action, log.targetType, log.targetId, log.authorUserId], [1, "app", "feed_post_edit", "post", post.id, 2]);
  assert.equal(log.payload.previousBody, "post de beto");
  assert.ok(w.audits.every((a) => a.action === "feed_moderator_add"), "AdminMemberAudits es solo del panel");
  await assert.rejects(w.service.mod.editPost(1, String(post.id), { body: "x", uploadIds: [999] }), (e: any) => e.status === 400);

  const ec = await w.service.mod.editComment(1, String(comment.id), { body: "comentario moderado" });
  assert.equal(ec.body, "comentario moderado");
  assert.equal(w.modLogs.at(-1)!.action, "feed_comment_edit");

  w.reports.push({ id: 500, reporterUserId: 4, targetType: "comment", targetId: comment.id, reason: "spam", note: null, status: "open", resolvedBy: null, resolvedAt: null, createdAt: new Date() } as any);
  assert.deepEqual(await w.service.mod.deleteComment(1, String(comment.id)), { id: comment.id, deleted: true });
  assert.equal(w.comments.get(comment.id)!.status, "deleted");
  assert.equal(w.reports.find((r) => r.id === 500)!.status, "resolved", "sus denuncias se cierran");
  assert.equal(w.modLogs.at(-1)!.action, "feed_comment_delete");

  assert.deepEqual(await w.service.mod.deletePost(1, String(post.id)), { id: post.id, deleted: true });
  assert.equal(w.posts.get(post.id)!.status, "deleted");
  assert.equal(w.modLogs.at(-1)!.action, "feed_post_delete");
  // Lo borrado ya no se toca (ni se "restaura" editando).
  await assert.rejects(w.service.mod.editPost(1, String(post.id), { body: "y" }), code("UC-FEED-404", 404));
  await assert.rejects(w.service.mod.deletePost(1, String(post.id)), code("UC-FEED-404", 404));

  const history = await w.service.admin.moderationLog({});
  assert.equal(history.items.length, 4);
  assert.equal(history.items[0].moderator!.username, "ANTRAX");
  assert.equal(history.items[0].author!.username, "beto");
});

test("moderación app: solo lo visible para el moderador; no modera a otro moderador; suspendido o quitado pierde el rol al instante", async () => {
  const { w, post, comment } = await modWorld();
  // Oculto por el panel: desde la app es 404 (no se revela).
  w.posts.get(post.id)!.status = "hidden_admin";
  await assert.rejects(w.service.mod.deletePost(1, String(post.id)), code("UC-FEED-404", 404));
  await assert.rejects(w.service.mod.editComment(1, String(comment.id), { body: "x" }), code("UC-FEED-404", 404), "comentario de un post oculto");
  w.posts.get(post.id)!.status = "visible";
  // Bloqueo entre moderador y autor: 404.
  w.blocks.push([1, 3]);
  await assert.rejects(w.service.mod.deleteComment(1, String(comment.id)), code("UC-FEED-404", 404));
  w.blocks.length = 0;
  // Otro moderador: 403 UC-FEED-015; el panel sí puede.
  await w.service.admin.addModerator(7, { username: "beto" });
  await assert.rejects(w.service.mod.editPost(1, String(post.id), { body: "x" }), code("UC-FEED-015", 403));
  await assert.rejects(w.service.mod.deletePost(1, String(post.id)), code("UC-FEED-015", 403));
  await w.service.admin.editPost(7, String(post.id), { body: "el panel sí" });
  // Lo propio con las rutas de moderación también queda en el log.
  const own = await w.service.createPost(1, { body: "mío" });
  await w.service.mod.editPost(1, String(own.id), { body: "mío editado" });
  // Suspendido: 403 con until y canModerate false.
  w.bans.push({ id: 1, userId: 1, until: null, reason: "x", createdBy: 7, createdAt: new Date(), liftedAt: null });
  await assert.rejects(w.service.mod.deleteComment(1, String(comment.id)), code("UC-FEED-403", 403));
  assert.deepEqual(await w.service.viewerInfo(1), { canModerate: false });
  w.bans.length = 0;
  // Quitado en el panel: 403 en la llamada siguiente.
  await w.service.admin.removeModerator(7, "1");
  await assert.rejects(w.service.mod.deleteComment(1, String(comment.id)), code("UC-FEED-014", 403));
  assert.equal(w.comments.get(comment.id)!.status, "visible");
  // Cuenta desactivada: 401 aunque siga en la tabla.
  await w.service.admin.addModerator(7, { userId: 1 });
  w.users.get(1)!.status = false;
  await assert.rejects(w.service.mod.deleteComment(1, String(comment.id)), (e: any) => e.status === 401);
});

test("panel: alta y baja de moderadores por id o username, idempotente, auditada; nada de esto existe para la app", async () => {
  const w = makeWorld();
  w.addUser(1, "ANTRAX");
  w.addUser(5, "Inactivo", { active: false });
  const added = await w.service.admin.addModerator(7, { username: "@antrax" });
  assert.deepEqual([added.userId, added.added], [1, true]);
  assert.equal((await w.service.admin.addModerator(7, { userId: "1" })).alreadyModerator, true);
  assert.equal(w.audits.filter((a) => a.action === "feed_moderator_add").length, 1);
  await assert.rejects(w.service.admin.addModerator(7, { userId: 5 }), code("UC-FEED-404"), "cuenta inactiva");
  await assert.rejects(w.service.admin.addModerator(7, { username: "nadie" }), code("UC-FEED-404"));
  await assert.rejects(w.service.admin.addModerator(7, {}), code("UC-FEED-001"));
  await assert.rejects(w.service.admin.addModerator(7, { userId: "1 OR 1=1" }), (e: any) => e.status === 400);
  const list = await w.service.admin.moderators();
  assert.deepEqual(list.map((m) => [m.userId, m.username, m.createdBy]), [[1, "ANTRAX", 7]]);
  assert.deepEqual(await w.service.admin.removeModerator(7, "1"), { userId: 1, removed: true });
  await assert.rejects(w.service.admin.removeModerator(7, "1"), code("UC-FEED-404"));
  assert.equal(w.audits.at(-1)!.action, "feed_moderator_remove");
  // La API de la app no tiene forma de escribir FeedModerators: solo admin.* lo hace.
  const appMethods = Object.keys(w.service).filter((k) => k !== "admin");
  assert.ok(!appMethods.some((k) => /moderator/i.test(k)), appMethods.join(","));
  assert.deepEqual(Object.keys(w.service.mod).sort(), ["deleteComment", "deletePost", "editComment", "editPost"]);
});
