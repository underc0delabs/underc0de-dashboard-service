import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Request } from "express";
import {
  buildVisibleForum,
  computeVisibleBoardIds,
  ForumStructure,
  PRO_CATEGORY_ID,
  PRO_CATEGORY_NAME,
  RawBoard,
} from "./domain/boardVisibility.js";
import { ForumBrowseGateway, ForumBrowseService, PostRow, TopicRow } from "./forumBrowseService.js";
import { ForumViewerResolver } from "../infrastructure/forumViewer.js";

const PRO = 36;

const board = (id: number, patch: Partial<RawBoard> = {}): RawBoard => ({
  id,
  categoryId: 1,
  parentId: 0,
  order: id,
  name: `Board ${id}`,
  description: "",
  memberGroups: "-1,0",
  denyMemberGroups: "",
  redirect: "",
  numTopics: 1,
  numPosts: 2,
  profileId: 1,
  ...patch,
});

/**
 * 10 pública; 288 PRO (en la categoría Staff) con hija 289 PRO; 50 PRO hija de la
 * pública 10; 185 solo VIP (18); 60 PRO pero denegada al PRO; 70 PRO con redirección;
 * 71 PRO hija de la VIP 185; 161 papelera (aunque tenga el grupo PRO).
 */
const structure: ForumStructure = {
  recycleBoardId: 161,
  postPermissions: [
    // Perfil 1: miembros comunes abren y responden. Perfil 2: solo el grupo PRO responde.
    { profileId: 1, groupId: 0, permission: "post_new", addDeny: 1 },
    { profileId: 1, groupId: 0, permission: "post_reply_any", addDeny: 1 },
    { profileId: 2, groupId: PRO, permission: "post_reply_any", addDeny: 1 },
    { profileId: 2, groupId: 99, permission: "post_new", addDeny: 1 },
  ],
  categories: [
    { id: 1, name: "General", order: 1 },
    { id: 2, name: "Staff", order: 2 },
  ],
  boards: [
    board(10),
    board(50, { parentId: 10, memberGroups: "36" }),
    board(288, { categoryId: 2, memberGroups: "36,18", profileId: 2, name: "Underc0de PRO" }),
    board(289, { categoryId: 2, parentId: 288, memberGroups: "36" }),
    board(185, { categoryId: 2, memberGroups: "30,18" }),
    board(71, { categoryId: 2, parentId: 185, memberGroups: "36" }),
    board(60, { categoryId: 2, memberGroups: "36", denyMemberGroups: "36" }),
    board(70, { categoryId: 2, memberGroups: "36", redirect: "https://x" }),
    board(161, { memberGroups: "-1,0,36" }),
  ],
};

const sorted = (s: Iterable<number>) => [...s].sort((a, b) => a - b);

const topicRow = (topicId: number, boardId: number): TopicRow => ({
  topicId,
  boardId,
  subject: `Tema ${topicId}`,
  replies: 1,
  views: 1,
  locked: false,
  approved: true,
  sticky: false,
  isMovedNotice: false,
  firstMsgId: topicId * 10,
  lastMsgId: topicId * 10,
  starterId: 5,
  firstPostTime: 1_700_000_000,
  lastPostTime: 1_700_000_000,
  starterName: "ana",
  lastPosterName: "ana",
  hasImage: false,
  bestMsgId: 0,
});

const gateway = (overrides: Partial<ForumBrowseGateway> = {}) => {
  const calls: Record<string, unknown[][]> = {};
  const track = (n: string, a: unknown[]) => (calls[n] ??= []).push(a);
  const g: ForumBrowseGateway = {
    async fetchStructure() {
      track("fetchStructure", []);
      return structure;
    },
    async searchSubjectTopics() {
      return [];
    },
    async searchBodyTopics() {
      return [];
    },
    async fetchTopicsByIds() {
      return [];
    },
    async fetchMessageBodies() {
      return new Map();
    },
    async listTopics(...a) {
      track("listTopics", a);
      return [];
    },
    async listMemberTopics(...a) {
      track("listMemberTopics", a);
      return [];
    },
    async popularTopicIds() {
      return [];
    },
    async fetchTopic() {
      return null;
    },
    async fetchPosts(): Promise<PostRow[]> {
      return [];
    },
    ...overrides,
  };
  return { g, calls };
};

const withPro = { proGroupId: () => PRO };

describe("forumBrowse PRO - visibilidad", () => {
  it("sin grupo PRO: solo lo público (igual que antes)", () => {
    assert.deepEqual(sorted(computeVisibleBoardIds(structure)), [10]);
    assert.deepEqual(sorted(computeVisibleBoardIds(structure, null)), [10]);
    assert.deepEqual(sorted(computeVisibleBoardIds(structure, 0)), [10]);
  });

  it("vista PRO: suma las secciones del grupo PRO, nunca VIP, denegadas, redirecciones ni papelera", () => {
    assert.deepEqual(sorted(computeVisibleBoardIds(structure, PRO)), [10, 50, 288, 289]);
  });

  it("árbol PRO: categoría virtual primero, sin la categoría Staff; la PRO hija de una pública queda colgada de ella", () => {
    const { tree, postingById } = buildVisibleForum(structure, PRO);
    assert.deepEqual(
      tree.categories.map((c) => [c.id, c.name]),
      [
        [PRO_CATEGORY_ID, PRO_CATEGORY_NAME],
        [1, "General"],
      ],
    );
    const proCat = tree.categories[0];
    assert.deepEqual(proCat.boards.map((b) => b.id), [288]);
    assert.deepEqual(proCat.boards[0].children.map((b) => b.id), [289]);
    assert.deepEqual(tree.categories[1].boards[0].children.map((b) => b.id), [50]);
    // Pistas: 288 deja responder al grupo PRO (perfil 2), pero no abrir temas (eso es del grupo 99).
    assert.deepEqual(postingById.get(288), { canPost: false, canReply: true });
    // 50 solo tiene al grupo PRO, y el perfil 1 no le da nada al grupo PRO.
    assert.deepEqual(postingById.get(50), { canPost: false, canReply: false });
    assert.deepEqual(postingById.get(10), { canPost: true, canReply: true });
  });

  it("árbol público: sin categoría PRO", () => {
    const { tree } = buildVisibleForum(structure);
    assert.deepEqual(tree.categories.map((c) => c.id), [1]);
    assert.deepEqual(tree.categories[0].boards[0].children, []);
  });
});

describe("forumBrowse PRO - servicio", () => {
  it("boards: público vs PRO, con caché separada por vista", async () => {
    const { g, calls } = gateway();
    const svc = ForumBrowseService(g, withPro);
    const pub = await svc.boards();
    const pro = await svc.boards({ pro: true });
    await svc.boards({ pro: false });
    await svc.boards({ pro: true });
    assert.equal(calls.fetchStructure.length, 2);
    assert.equal(pub.categories.some((c) => c.id === PRO_CATEGORY_ID), false);
    assert.equal(pro.categories[0].id, PRO_CATEGORY_ID);
  });

  it("viewer PRO sin FORUM_PRO_GROUP_ID configurado: vista pública", async () => {
    const svc = ForumBrowseService(gateway().g, { proGroupId: () => null });
    const res = await svc.boards({ pro: true });
    assert.deepEqual(res.categories.map((c) => c.id), [1]);
  });

  it("tema de la sección PRO: 404 para el público, visible para PRO", async () => {
    const { g } = gateway({
      async fetchTopic() {
        return topicRow(7, 288);
      },
    });
    const svc = ForumBrowseService(g, withPro);
    await assert.rejects(svc.topic("7", {}), (e: any) => e.status === 404);
    await assert.rejects(svc.topic("7", {}, { pro: false }), (e: any) => e.status === 404);
    const res = await svc.topic("7", {}, { pro: true });
    assert.equal(res.topic.boardName, "Underc0de PRO");
    assert.equal(res.topic.canReply, true);
  });

  it("listados: la sección PRO pedida a mano da 404 al público; recientes PRO incluye las PRO", async () => {
    const { g, calls } = gateway();
    const svc = ForumBrowseService(g, withPro);
    await assert.rejects(svc.topics({ board: "288" }), (e: any) => e.status === 404);
    await svc.topics({ board: "288" }, { pro: true });
    assert.deepEqual(sorted(calls.listTopics[0][0] as number[]), [288, 289]);
    await svc.topics({}, { pro: true });
    assert.deepEqual(sorted(calls.listTopics[1][0] as number[]), [10, 50, 288, 289]);
    await svc.topics({});
    assert.deepEqual(sorted(calls.listTopics[2][0] as number[]), [10]);
  });

  it("recentListItems ('Para vos') sigue siendo solo público", async () => {
    const { g, calls } = gateway();
    await ForumBrowseService(g, withPro).recentListItems(10);
    assert.deepEqual(sorted(calls.listTopics[0][0] as number[]), [10]);
  });
});

describe("forumBrowse PRO - quién mira", () => {
  const prev = process.env.FORUM_PRO_GROUP_ID;
  afterEach(() => {
    if (prev === undefined) delete process.env.FORUM_PRO_GROUP_ID;
    else process.env.FORUM_PRO_GROUP_ID = prev;
  });

  const req = (auth: unknown) => ({ auth }) as unknown as Request;
  const repo = (users: Record<string, unknown>) => {
    const seen: string[] = [];
    return {
      seen,
      getById: async (id: string) => {
        seen.push(id);
        if (id === "666") throw new Error("db");
        return users[id] ?? null;
      },
    };
  };
  const users = {
    "1": { id: 1, status: true, vip: true },
    "2": { id: 2, status: true, vip: false },
    "3": { id: 3, status: false, vip: true },
    "4": { id: 4, status: true, is_pro: true },
  };

  it("solo usuarios de la app activos y PRO; panel, altas nuevas, errores y sin sesión: público", async () => {
    process.env.FORUM_PRO_GROUP_ID = "36";
    const r = repo(users);
    const resolve = ForumViewerResolver(r);
    assert.deepEqual(await resolve(req({ id: "1" })), { pro: true });
    assert.deepEqual(await resolve(req({ id: "4" })), { pro: true });
    assert.deepEqual(await resolve(req({ id: "2" })), { pro: false });
    assert.deepEqual(await resolve(req({ id: "3" })), { pro: false });
    assert.deepEqual(await resolve(req({ id: "99" })), { pro: false });
    assert.deepEqual(await resolve(req({ id: "666" })), { pro: false });
    assert.deepEqual(await resolve(req(undefined)), { pro: false });
    assert.deepEqual(await resolve(req({ id: "1", isDashboardUser: true })), { pro: false });
    assert.deepEqual(await resolve(req({ id: "1", isAdmin: true })), { pro: false });
    assert.deepEqual(await resolve(req({ isNewUser: true, email: "x@y" })), { pro: false });
    assert.deepEqual(await resolve(req({ id: "abc" })), { pro: false });
  });

  it("sin FORUM_PRO_GROUP_ID no consulta al usuario", async () => {
    delete process.env.FORUM_PRO_GROUP_ID;
    const r = repo(users);
    assert.deepEqual(await ForumViewerResolver(r)(req({ id: "1" })), { pro: false });
    assert.deepEqual(r.seen, []);
  });

  it("cachea 1 minuto por usuario", async () => {
    process.env.FORUM_PRO_GROUP_ID = "36";
    let t = 0;
    const r = repo(users);
    const resolve = ForumViewerResolver(r, { now: () => t });
    await resolve(req({ id: "1" }));
    await resolve(req({ id: "1" }));
    t = 61_000;
    await resolve(req({ id: "1" }));
    assert.deepEqual(r.seen, ["1", "1"]);
  });
});
