import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RawBoard, ForumStructure, computeVisibleBoardIds } from "./domain/boardVisibility.js";
import { BodyHit, ForumBrowseGateway, ForumBrowseService, PostRow, TopicRow, safeAvatarUrl } from "./forumBrowseService.js";

const board = (id: number, patch: Partial<RawBoard> = {}): RawBoard => ({
  id,
  categoryId: 1,
  parentId: 0,
  order: id,
  name: `Board ${id}`,
  description: "",
  memberGroups: "-1,0,2",
  denyMemberGroups: "",
  redirect: "",
  numTopics: 1,
  numPosts: 2,
  profileId: 1,
  ...patch,
});

/** 10, 11 (hija de 10), 12 (nieta) públicas; 20 VIP; 21 hija pública de 20; 161 papelera; 283 redirección; 30 denegada. */
const structure: ForumStructure = {
  recycleBoardId: 161,
  // Perfil 1: abrir y responder; 3: solo responder; 4: nada; 5: concedido pero post_new denegado.
  postPermissions: [
    { profileId: 1, permission: "post_new", addDeny: 1 },
    { profileId: 1, permission: "post_reply_any", addDeny: 1 },
    { profileId: 3, permission: "post_reply_any", addDeny: 1 },
    { profileId: 5, permission: "post_reply_any", addDeny: 1 },
    { profileId: 5, permission: "post_new", addDeny: 0 },
  ],
  categories: [
    { id: 2, name: "Programación", order: 2 },
    { id: 1, name: "Seguridad &amp; Hacking", order: 1 },
    { id: 3, name: "Staff", order: 3 },
  ],
  boards: [
    board(11, { parentId: 10, order: 1, name: "Sub <b>11</b>", profileId: 3 }),
    board(10, { order: 5, description: "[b]Desc[/b] &amp; más" }),
    board(12, { parentId: 11, profileId: 4 }),
    board(13, { categoryId: 2, order: 1, profileId: 5 }),
    board(20, { memberGroups: "2,9" }),
    board(21, { parentId: 20 }),
    board(161),
    board(283, { redirect: "https://otro.sitio" }),
    board(30, { denyMemberGroups: "-1" }),
    board(31, { categoryId: 3, memberGroups: "1" }),
    board(40, { categoryId: 99 }),
  ],
};

const topicRow = (topicId: number, boardId: number, patch: Partial<TopicRow> = {}): TopicRow => ({
  topicId,
  boardId,
  subject: `Tema ${topicId}`,
  replies: 3,
  views: 10,
  locked: false,
  approved: true,
  sticky: false,
  isMovedNotice: false,
  firstMsgId: topicId * 100,
  lastMsgId: topicId * 100 + 5,
  starterId: 5,
  firstPostTime: 1_600_000_000,
  lastPostTime: 1_700_000_000,
  starterName: "ana",
  lastPosterName: "beto",
  hasImage: false,
  bestMsgId: 0,
  ...patch,
});

type Calls = Record<string, unknown[][]>;

const fakeGateway = (overrides: Partial<ForumBrowseGateway> = {}) => {
  const calls: Calls = {};
  const track = (name: string, args: unknown[]) => (calls[name] ??= []).push(args);
  const gateway: ForumBrowseGateway = {
    async fetchStructure() {
      track("fetchStructure", []);
      return structure;
    },
    async searchSubjectTopics(...args) {
      track("searchSubjectTopics", args);
      return [];
    },
    async searchBodyTopics(...args): Promise<BodyHit[]> {
      track("searchBodyTopics", args);
      return [];
    },
    async fetchTopicsByIds(...args) {
      track("fetchTopicsByIds", args);
      return [];
    },
    async fetchMessageBodies(...args) {
      track("fetchMessageBodies", args);
      return new Map();
    },
    async listTopics(...args) {
      track("listTopics", args);
      return [];
    },
    async listMemberTopics(...args) {
      track("listMemberTopics", args);
      return [];
    },
    async popularTopicIds(...args) {
      track("popularTopicIds", args);
      return [];
    },
    async fetchTopic(...args) {
      track("fetchTopic", args);
      return null;
    },
    async fetchPosts(...args): Promise<PostRow[]> {
      track("fetchPosts", args);
      return [];
    },
    ...overrides,
  };
  return { gateway, calls };
};

const rejects = async (p: Promise<unknown>, code: string, status: number) => {
  await assert.rejects(p, (e: any) => e.code === code && e.status === status);
};

describe("forumBrowse - visibilidad de secciones", () => {
  it("solo secciones de invitados, sin papelera, redirecciones, denegadas ni hijas de privadas", () => {
    const ids = [...computeVisibleBoardIds(structure)].sort((a, b) => a - b);
    assert.deepEqual(ids, [10, 11, 12, 13]);
  });

  it("árbol ordenado como la web, con texto plano y sin categorías vacías", async () => {
    const { gateway } = fakeGateway();
    const tree = await ForumBrowseService(gateway).boards();
    assert.deepEqual(tree, {
      categories: [
        {
          id: 1,
          name: "Seguridad & Hacking",
          boards: [
            {
              id: 10,
              name: "Board 10",
              description: "Desc & más",
              topics: 1,
              posts: 2,
              canPost: true,
              canReply: true,
              children: [
                {
                  id: 11,
                  name: "Sub 11",
                  description: "",
                  topics: 1,
                  posts: 2,
                  canPost: false,
                  canReply: true,
                  children: [
                    { id: 12, name: "Board 12", description: "", topics: 1, posts: 2, canPost: false, canReply: false, children: [] },
                  ],
                },
              ],
            },
          ],
        },
        {
          id: 2,
          name: "Programación",
          boards: [{ id: 13, name: "Board 13", description: "", topics: 1, posts: 2, canPost: false, canReply: true, children: [] }],
        },
      ],
    });
  });

  it("cachea la estructura 5 minutos", async () => {
    let t = 0;
    const { gateway, calls } = fakeGateway();
    const svc = ForumBrowseService(gateway, { now: () => t });
    await svc.boards();
    t = 4 * 60_000;
    await svc.boards();
    assert.equal(calls.fetchStructure.length, 1);
    t = 5 * 60_000 + 1;
    await svc.boards();
    assert.equal(calls.fetchStructure.length, 2);
  });

  it("un error de la base no queda cacheado", async () => {
    let fail = true;
    const { gateway } = fakeGateway({
      async fetchStructure() {
        if (fail) throw new Error("ER_ACCESS_DENIED select * from smf_boards");
        return structure;
      },
    });
    const svc = ForumBrowseService(gateway);
    await assert.rejects(svc.boards());
    fail = false;
    assert.equal((await svc.boards()).categories.length, 2);
  });
});

describe("forumBrowse - búsqueda", () => {
  it("valida antes de tocar la base", async () => {
    const { gateway, calls } = fakeGateway();
    const svc = ForumBrowseService(gateway);
    await rejects(svc.search({ q: "ab" }), "UC-FRM-003", 400);
    await rejects(svc.search({ q: "nmap", page: "11" }), "UC-FRM-005", 400);
    await rejects(svc.search({ q: "nmap", board: "x" }), "UC-FRM-004", 400);
    assert.equal(calls.searchSubjectTopics, undefined);
  });

  it("secciones privadas, papelera o inexistentes: 404 aunque se pidan a mano", async () => {
    const svc = ForumBrowseService(fakeGateway().gateway);
    for (const b of ["20", "21", "161", "283", "30", "31", "40", "999"]) {
      await rejects(svc.search({ q: "nmap", board: b }), "UC-FRM-007", 404);
      await rejects(svc.topics({ board: b }), "UC-FRM-007", 404);
    }
  });

  it("sin sección consulta solo las públicas; con sección, ella y sus hijas", async () => {
    const { gateway, calls } = fakeGateway();
    const svc = ForumBrowseService(gateway);
    await svc.search({ q: "nmap scan" });
    assert.deepEqual([...(calls.searchSubjectTopics[0][0] as number[])].sort(), [10, 11, 12, 13]);
    assert.deepEqual(calls.searchSubjectTopics[0][1], ["%nmap%", "%scan%"]);
    assert.deepEqual(calls.searchBodyTopics[0].slice(1), ["+nmap* +scan*", 21]);
    await svc.search({ q: "nmap", board: "11" });
    assert.deepEqual([...(calls.searchSubjectTopics[1][0] as number[])].sort(), [11, 12]);
  });

  it("asunto primero, después cuerpo, un resultado por tema, y descarta lo no público", async () => {
    const rows = new Map<number, TopicRow>([
      [1, topicRow(1, 10, { subject: "Guía de &lt;Nmap&gt;", hasImage: true })],
      [2, topicRow(2, 13, { bestMsgId: 205 })],
      [3, topicRow(3, 20)], // la base nunca debería devolverlo, pero si pasa se descarta
      [4, topicRow(4, 11, { approved: false })],
      [5, topicRow(5, 12, { isMovedNotice: true })],
    ]);
    const { gateway, calls } = fakeGateway({
      async searchSubjectTopics() {
        return [2];
      },
      async searchBodyTopics() {
        return [
          { topicId: 1, msgId: 150 },
          { topicId: 2, msgId: 250 },
          { topicId: 3, msgId: 350 },
          { topicId: 4, msgId: 450 },
          { topicId: 5, msgId: 550 },
        ];
      },
      async fetchTopicsByIds(ids) {
        calls.fetchTopicsByIds = [[ids]];
        return ids.map((id) => rows.get(id)!).filter(Boolean);
      },
      async fetchMessageBodies(ids) {
        calls.fetchMessageBodies = [[ids]];
        return new Map([
          [200, "Primer mensaje sobre [b]nmap[/b]"],
          [150, "&lt;script&gt;alert(1)&lt;/script&gt; usá nmap -sV"],
        ]);
      },
    });
    const res = await ForumBrowseService(gateway).search({ q: "nmap" });
    assert.deepEqual(calls.fetchTopicsByIds[0][0], [2, 1, 3, 4, 5]);
    // Tema 2 por asunto (snippet de su primer mensaje); tema 1 por cuerpo (snippet del mensaje que matcheó).
    assert.deepEqual([...(calls.fetchMessageBodies[0][0] as number[])].sort(), [150, 200]);
    assert.deepEqual(res, {
      page: 1,
      hasMore: false,
      items: [
        {
          topicId: 2,
          subject: "Tema 2",
          boardId: 13,
          boardName: "Board 13",
          snippet: "Primer mensaje sobre nmap",
          replies: 3,
          views: 10,
          lastPostAt: "2023-11-14T22:13:20.000Z",
          starterName: "ana",
          lastPosterName: "beto",
          hasImage: false,
          solved: true,
        },
        {
          topicId: 1,
          subject: "Guía de <Nmap>",
          boardId: 10,
          boardName: "Board 10",
          snippet: "<script>alert(1)</script> usá nmap -sV",
          replies: 3,
          views: 10,
          lastPostAt: "2023-11-14T22:13:20.000Z",
          starterName: "ana",
          lastPosterName: "beto",
          hasImage: true,
          solved: false,
        },
      ],
    });
  });

  it("paginación: 20 por página y hasMore", async () => {
    const ids = Array.from({ length: 45 }, (_, i) => i + 1);
    const { gateway } = fakeGateway({
      async searchSubjectTopics(_b, _p, limit) {
        return ids.slice(0, limit);
      },
      async fetchTopicsByIds(page) {
        return page.map((id) => topicRow(id, 10));
      },
    });
    const svc = ForumBrowseService(gateway);
    const p2 = await svc.search({ q: "kali", page: "2" });
    assert.deepEqual(p2.items.map((i) => i.topicId), ids.slice(20, 40));
    assert.equal(p2.hasMore, true);
    const p3 = await svc.search({ q: "kali", page: "3" });
    assert.deepEqual(p3.items.map((i) => i.topicId), ids.slice(40));
    assert.equal(p3.hasMore, false);
  });

  it("palabras cortas: sin FULLTEXT, solo asunto", async () => {
    const { gateway, calls } = fakeGateway();
    await ForumBrowseService(gateway).search({ q: "sql php" });
    assert.equal(calls.searchBodyTopics, undefined);
    assert.deepEqual(calls.searchSubjectTopics[0][1], ["%sql%", "%php%"]);
  });

  it("sin palabras útiles no consulta la base", async () => {
    const { gateway, calls } = fakeGateway();
    const res = await ForumBrowseService(gateway).search({ q: "+-<>()~*\"@" });
    assert.deepEqual(res, { items: [], page: 1, hasMore: false });
    assert.equal(calls.searchSubjectTopics, undefined);
    assert.equal(calls.searchBodyTopics, undefined);
  });
});

describe("forumBrowse - listados y tema", () => {
  it("recientes / sin respuesta sobre las secciones públicas", async () => {
    const { gateway, calls } = fakeGateway({
      async listTopics(boardIds, sort, offset, limit) {
        calls.listTopics = [[boardIds, sort, offset, limit]];
        return [topicRow(1, 10), topicRow(2, 20)];
      },
    });
    const res = await ForumBrowseService(gateway).topics({ sort: "recent", page: "2" });
    assert.deepEqual(calls.listTopics[0].slice(1), ["recent", 20, 21]);
    assert.deepEqual([...(calls.listTopics[0][0] as number[])].sort(), [10, 11, 12, 13]);
    assert.deepEqual(res.items.map((i) => i.topicId), [1]);
  });

  it("sin respuesta (inicio): solo secciones de dudas visibles y sin contar al bot", async () => {
    const seen: unknown[][] = [];
    const { gateway } = fakeGateway({
      async listTopics(...args) {
        seen.push(args);
        return [topicRow(1, 11), topicRow(2, 13)];
      },
    });
    const service = ForumBrowseService(gateway, { questionsBoardIds: () => [11, 20], botMemberIds: () => [999] });
    const res = await service.topics({ sort: "unanswered", page: "2" });
    // 11 + su hija 12; 20 (VIP) no es visible; 13 no es de dudas.
    assert.deepEqual([...(seen[0][0] as number[])].sort(), [11, 12]);
    assert.deepEqual(seen[0].slice(1), ["unanswered", 20, 21, { ignoreReplyMemberIds: [999] }]);
    // Defensa extra: un tema de otra sección que se cuele no sale.
    assert.deepEqual(res.items.map((i) => i.topicId), [1]);
  });

  it("sin respuesta: si la sección de dudas no es visible, vacío y sin consultar", async () => {
    const { gateway, calls } = fakeGateway();
    const service = ForumBrowseService(gateway, { questionsBoardIds: () => [20, 161], botMemberIds: () => [999] });
    assert.deepEqual(await service.topics({ sort: "unanswered" }), { items: [], page: 1, hasMore: false });
    assert.equal(calls.listTopics, undefined);
  });

  it("sin respuesta dentro de una sección: esa sección; el bot solo se ignora en las de dudas", async () => {
    const seen: unknown[][] = [];
    const { gateway } = fakeGateway({
      async listTopics(...args) {
        seen.push(args);
        return [];
      },
    });
    const service = ForumBrowseService(gateway, { questionsBoardIds: () => [11], botMemberIds: () => [999] });
    await service.topics({ sort: "unanswered", board: "13" });
    await service.topics({ sort: "unanswered", board: "11" });
    await service.topics({ sort: "recent" });
    assert.deepEqual(seen[0][0], [13]);
    assert.equal(seen[0][4], undefined);
    assert.deepEqual([...(seen[1][0] as number[])].sort(), [11, 12]);
    assert.deepEqual(seen[1][4], { ignoreReplyMemberIds: [999] });
    assert.deepEqual([...(seen[2][0] as number[])].sort(), [10, 11, 12, 13]);
    assert.equal(seen[2][4], undefined);
  });

  it("recentListItems excluye las secciones pedidas y sus subsecciones", async () => {
    const seen: unknown[][] = [];
    const { gateway } = fakeGateway({
      async listTopics(...args) {
        seen.push(args);
        return [topicRow(1, 10), topicRow(2, 11), topicRow(3, 13)];
      },
    });
    const items = await ForumBrowseService(gateway).recentListItems(50, { excludeBoardIds: [11] });
    assert.deepEqual([...(seen[0][0] as number[])].sort(), [10, 13]);
    assert.deepEqual(items.map((i) => i.id_topic), [1, 3]);
  });

  it("memberTopics: temas del miembro en secciones visibles, por página", async () => {
    const seen: unknown[][] = [];
    const rows = Array.from({ length: 21 }, (_, i) => topicRow(100 + i, i === 3 ? 20 : 10));
    const { gateway } = fakeGateway({
      async listMemberTopics(...args) {
        seen.push(args);
        return rows;
      },
    });
    const res = await ForumBrowseService(gateway).memberTopics(77, { page: "2" });
    assert.equal(seen[0][0], 77);
    assert.deepEqual([...(seen[0][1] as number[])].sort(), [10, 11, 12, 13]);
    assert.deepEqual(seen[0].slice(2), [20, 21]);
    assert.equal(res.hasMore, true);
    // El de la sección VIP (20) no sale aunque la base lo devuelva.
    assert.equal(res.items.length, 19);
    assert.ok(!res.items.some((i) => i.boardId === 20));
    await rejects(ForumBrowseService(gateway).memberTopics(77, { page: "0" }), "UC-FRM-005", 400);
    assert.deepEqual(await ForumBrowseService(gateway).memberTopics(0, {}), { items: [], page: 1, hasMore: false });
  });

  it("tema de sección privada, papelera, no aprobado o movido: 404 (mismo error que inexistente)", async () => {
    for (const row of [
      null,
      topicRow(7, 20),
      topicRow(7, 21),
      topicRow(7, 161),
      topicRow(7, 10, { approved: false }),
      topicRow(7, 10, { isMovedNotice: true }),
    ]) {
      const { gateway, calls } = fakeGateway({
        async fetchTopic() {
          return row;
        },
      });
      await rejects(ForumBrowseService(gateway).topic("7", {}), "UC-FRM-007", 404);
      assert.equal(calls.fetchPosts, undefined);
    }
    await rejects(ForumBrowseService(fakeGateway().gateway).topic("abc", {}), "UC-FRM-001", 400);
  });

  it("tema público: posts en texto plano, 20 por página", async () => {
    const posts: PostRow[] = Array.from({ length: 21 }, (_, i) => ({
      msgId: 700 + i,
      memberId: i === 1 ? 0 : i === 2 ? 6 : 5,
      authorName: "Juan &amp; Co",
      avatar: i === 0 ? "https://cdn.x/a.png" : "http://inseguro/a.png",
      postedAt: 1_700_000_000,
      body: "[quote author=ana]hola[/quote]Respuesta<br />[b]ok[/b]",
    }));
    const { gateway, calls } = fakeGateway({
      async fetchTopic() {
        return topicRow(7, 11, { locked: true, subject: "Re: &quot;x&quot;", bestMsgId: 702 });
      },
      async fetchPosts(...args) {
        calls.fetchPosts = [args];
        return posts;
      },
    });
    const res = await ForumBrowseService(gateway).topic("7", { page: "3" });
    assert.deepEqual(calls.fetchPosts[0], [7, 11, 40, 21]);
    assert.deepEqual(res.topic, {
      id: 7,
      subject: 'Re: "x"',
      boardId: 11,
      boardName: "Sub 11",
      replies: 3,
      views: 10,
      locked: true,
      starterId: 5,
      starterName: "ana",
      firstPostAt: "2020-09-13T12:26:40.000Z",
      // La sección deja responder, pero el tema está cerrado.
      canReply: false,
      bestAnswerMsgId: 702,
    });
    assert.equal(res.posts.length, 20);
    assert.equal(res.hasMore, true);
    assert.equal(res.page, 3);
    assert.deepEqual(res.posts[0], {
      id: 700,
      authorName: "Juan & Co",
      authorId: 5,
      avatarUrl: "https://cdn.x/a.png",
      postedAt: "2023-11-14T22:13:20.000Z",
      isStarter: true,
      body: "> ana escribió:\n> hola\nRespuesta\nok",
      bbc: "[quote author=ana]hola[/quote]Respuesta<br />[b]ok[/b]",
    });
    assert.equal(res.posts[1].authorId, null);
    assert.equal(res.posts[1].avatarUrl, null);
    assert.equal(res.posts[1].isStarter, false);
    assert.equal(res.posts[2].isStarter, false);
  });

  it("avatar: solo https absoluto", () => {
    assert.equal(safeAvatarUrl("https://x.org/a.png"), "https://x.org/a.png");
    for (const bad of ["http://x/a.png", "javascript:alert(1)", "avatar.png", "https://u:p@x/a", "", null, 'https://x/"a']) {
      assert.equal(safeAvatarUrl(bad), null, String(bad));
    }
  });
});

describe("forumBrowse - permisos, BBCode, populares y listado para 'Para vos'", () => {
  it("pistas de publicación: solo miembros comunes, sin redirección ni papelera", async () => {
    const { memberPostingByProfile, postingHintsFor } = await import("./domain/boardVisibility.js");
    const byProfile = memberPostingByProfile(structure.postPermissions);
    assert.deepEqual(byProfile.get(1), { canPost: true, canReply: true });
    assert.deepEqual(byProfile.get(5), { canPost: false, canReply: true });
    assert.equal(byProfile.get(4), undefined);
    const no = { canPost: false, canReply: false };
    assert.deepEqual(postingHintsFor(board(50, { memberGroups: "-1,2" }), byProfile, 161), no);
    assert.deepEqual(postingHintsFor(board(50, { denyMemberGroups: "0" }), byProfile, 161), no);
    assert.deepEqual(postingHintsFor(board(161), byProfile, 161), no);
    assert.deepEqual(postingHintsFor(board(50, { redirect: "https://x" }), byProfile, 161), no);
    assert.deepEqual(postingHintsFor(board(50), byProfile, 161), { canPost: true, canReply: true });
  });

  it("tema abierto en sección que deja responder: canReply true; sin permiso: false", async () => {
    for (const [boardId, expected] of [[10, true], [12, false]] as const) {
      const { gateway } = fakeGateway({
        async fetchTopic() {
          return topicRow(7, boardId, { starterId: 0 });
        },
      });
      const res = await ForumBrowseService(gateway).topic("7", {});
      assert.equal(res.topic.canReply, expected);
      assert.equal(res.topic.starterId, null);
      assert.equal(res.topic.bestAnswerMsgId, null);
    }
  });

  it("bbc: sin controles/bidi, sin HTML que no sea <br>, con tope de largo", async () => {
    const body = "a‮b\u0000c<br />d<script>x</script><img src=x onerror=1>&lt;ok&gt;";
    const { gateway } = fakeGateway({
      async fetchTopic() {
        return topicRow(7, 10);
      },
      async fetchPosts() {
        return [
          { msgId: 1, memberId: 5, authorName: "a", avatar: null, postedAt: 1, body },
          { msgId: 2, memberId: 5, authorName: "a", avatar: null, postedAt: 1, body: "x".repeat(70_000) },
        ];
      },
    });
    const res = await ForumBrowseService(gateway).topic("7", {});
    assert.equal(res.posts[0].bbc, "abc<br />d&lt;script>x&lt;/script>&lt;img src=x onerror=1>&lt;ok&gt;");
    assert.equal(res.posts[1].bbc.length, 60_000);
  });

  it("populares: ids cacheados por alcance, página con los temas públicos en orden", async () => {
    let t = 1_700_000_000_000;
    const { gateway, calls } = fakeGateway({
      async popularTopicIds(...args) {
        (calls.popularTopicIds ??= []).push(args);
        return [3, 1, 2, 9];
      },
      async fetchTopicsByIds(ids) {
        return ids.filter((id) => id !== 9).map((id) => topicRow(id, id === 2 ? 20 : 10));
      },
    });
    const svc = ForumBrowseService(gateway, { now: () => t });
    const res = await svc.topics({ sort: "popular" });
    assert.deepEqual(res.items.map((i) => i.topicId), [3, 1]);
    assert.equal(res.hasMore, false);
    const [boards, since, limit] = calls.popularTopicIds[0] as [number[], number, number];
    assert.deepEqual([...boards].sort(), [10, 11, 12, 13]);
    assert.equal(since, 1_700_000_000 - 30 * 86_400);
    assert.equal(limit, 201);
    await svc.topics({ sort: "popular" });
    assert.equal(calls.popularTopicIds.length, 1);
    t += 10 * 60_000 + 1;
    await svc.topics({ sort: "popular" });
    assert.equal(calls.popularTopicIds.length, 2);
    assert.deepEqual(await svc.topics({ sort: "popular", page: "11" }), { items: [], page: 11, hasMore: false });
  });

  it("recentListItems: todas las secciones públicas, formato de ?action=list, sin privados", async () => {
    const { gateway, calls } = fakeGateway({
      async listTopics(...args) {
        calls.listTopics = [args];
        return [
          topicRow(1, 11, { subject: "Re: &quot;hola&quot;‮", starterName: "Ana &amp; Co", sticky: true, hasImage: true, bestMsgId: 3 }),
          topicRow(2, 20),
          topicRow(3, 10, { approved: false }),
        ];
      },
    });
    const items = await ForumBrowseService(gateway).recentListItems(500);
    const [boards, sort, offset, limit] = calls.listTopics[0] as [number[], string, number, number];
    assert.deepEqual([...boards].sort(), [10, 11, 12, 13]);
    assert.deepEqual([sort, offset, limit], ["recent", 0, 100]);
    assert.equal(items.length, 1);
    assert.deepEqual(items[0], {
      id_topic: 1,
      subject: Buffer.from("Re: &quot;hola&quot;", "utf8").toString("base64"),
      poster_name: "Ana &amp; Co",
      id_member_started: 5,
      first_poster_time: 1_600_000_000,
      first_poster_time_iso: "2020-09-13T12:26:40.000Z",
      last_poster_time: 1_700_000_000,
      last_poster_time_iso: "2023-11-14T22:13:20.000Z",
      poster_time: 1_600_000_000,
      id_last_msg: 105,
      last_poster_name: "beto",
      num_replies: 3,
      num_views: 10,
      locked: 0,
      is_sticky: 1,
      id_board: 11,
      board_name: "Sub 11",
      has_image: true,
      solved: true,
    });
    const { toForumTopic } = await import("../../forumLibrary/core/domain/forumTopic.js");
    const parsed = toForumTopic(items[0])!;
    assert.equal(parsed.title, 'Re: "hola"');
    assert.equal(parsed.posterName, "Ana & Co");
    assert.equal(parsed.replyCount, 3);
    assert.equal(parsed.lastActivity, 1_700_000_000);
  });
});
