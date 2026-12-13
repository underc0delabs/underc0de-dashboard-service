import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ForumLibraryService, clampForYouLimit } from "./forumLibraryService.js";
import { FORUM_LIBRARY_MAX_ITEMS, parseForumTopicInput, toForumTopic } from "./domain/forumTopic.js";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

const fakeRepo = (opts: { skills?: string[] } = {}) => {
  const rows: Record<string, any[]> = { saved: [], following: [] };
  const acks: Array<[number, number]> = [];
  const repo: any = {
    list: async (kind: string, userId: number) => rows[kind].filter((r) => r.userId === userId),
    count: async (kind: string, userId: number) => rows[kind].filter((r) => r.userId === userId).length,
    exists: async (kind: string, userId: number, topicId: number) =>
      rows[kind].some((r) => r.userId === userId && r.topicId === topicId),
    upsert: async (kind: string, userId: number, input: any) => {
      const row = { userId, ...input, lastKnownReplyCount: input.snapshot.replyCount ?? 0 };
      rows[kind] = rows[kind].filter((r) => !(r.userId === userId && r.topicId === input.topicId));
      rows[kind].push(row);
      return row;
    },
    remove: async (kind: string, userId: number, topicId: number) => {
      const before = rows[kind].length;
      rows[kind] = rows[kind].filter((r) => !(r.userId === userId && r.topicId === topicId));
      return before - rows[kind].length;
    },
    getUserSkills: async () => opts.skills ?? [],
    listFollowsForTopics: async (ids: number[]) =>
      rows.following
        .filter((r) => ids.includes(r.topicId))
        .map((r) => ({ ...r, username: `user${r.userId}` })),
    getFollowerUserIds: async (topicId: number) =>
      rows.following.filter((r) => r.topicId === topicId).map((r) => r.userId),
    acknowledgeReplies: async (topicId: number, count: number) => {
      acks.push([topicId, count]);
      rows.following.forEach((r) => {
        if (r.topicId === topicId) r.lastKnownReplyCount = count;
      });
    },
  };
  return { repo, rows, acks };
};

const forumItems = [
  { id_topic: "1", subject: b64("Receta de &quot;empanadas&quot;"), num_replies: "0", last_poster_time: 300, last_poster_name: "a" },
  { id_topic: "2", subject: b64("Problema con Docker"), num_replies: "3", last_poster_time: 200, last_poster_name: "b" },
  { id_topic: "3", subject: b64("Kali Linux en VirtualBox"), num_replies: "7", last_poster_time: 100, last_poster_name: "user9" },
];

describe("forumTopic", () => {
  it("decodifica el item del foro (base64 + entidades)", () => {
    const t = toForumTopic(forumItems[0])!;
    assert.equal(t.title, 'Receta de "empanadas"');
    assert.equal(t.topicId, 1);
    assert.equal(toForumTopic({ id_topic: "abc" }), null);
  });

  it("valida el body de guardar/seguir", () => {
    const input = parseForumTopicInput({ topicId: "42", title: "  Hola\n mundo ", snapshot: { replyCount: 3, postedAt: 1700000000 } });
    assert.equal(input.topicId, 42);
    assert.equal(input.title, "Hola mundo");
    assert.equal(input.snapshot.replyCount, 3);
    assert.equal(input.snapshot.postedAt, new Date(1700000000 * 1000).toISOString());
    assert.throws(() => parseForumTopicInput({ topicId: -1, title: "x" }), /topicId/);
    assert.throws(() => parseForumTopicInput({ topicId: 1, title: "  " }), /título/);
  });
});

describe("ForumLibraryService", () => {
  it("guarda, lista y quita", async () => {
    const { repo } = fakeRepo();
    const service = ForumLibraryService(repo, async () => []);
    await service.add("saved", 5, { topicId: 2, title: "Docker" });
    assert.equal((await service.list("saved", 5)).length, 1);
    assert.deepEqual(await service.topicStatus(5, "2"), { topicId: 2, saved: true, following: false });
    assert.deepEqual(await service.remove("saved", 5, "2"), { topicId: 2, removed: true });
    assert.deepEqual(await service.remove("saved", 5, "2"), { topicId: 2, removed: false });
  });

  it("respeta el límite de items (pero re-guardar uno existente no cuenta)", async () => {
    const { repo, rows } = fakeRepo();
    rows.saved = Array.from({ length: FORUM_LIBRARY_MAX_ITEMS }, (_, i) => ({ userId: 1, topicId: i + 1, title: "t" }));
    const service = ForumLibraryService(repo, async () => []);
    await assert.rejects(service.add("saved", 1, { topicId: 9999, title: "x" }), (e: any) => e.code === "UC-FRM-002");
    await service.add("saved", 1, { topicId: 1, title: "x" });
  });

  it("forYou ordena por skills y temas seguidos, y devuelve el formato del foro", async () => {
    const { repo } = fakeRepo({ skills: ["Docker"] });
    const service = ForumLibraryService(repo, async () => forumItems);
    await service.add("following", 1, { topicId: 3, title: "Kali Linux en VirtualBox" });
    const feed = await service.forYou(1, "500");
    assert.equal(feed.personalized, true);
    assert.deepEqual(feed.emsg.map((i: any) => i.id_topic), ["3", "2", "1"]);
    assert.deepEqual(feed.emsg[1].for_you_matches, ["Docker"]);
    assert.equal(feed.interests[0], "Docker");
    assert.equal(clampForYouLimit("500"), 100);
    assert.equal(clampForYouLimit("x"), 50);
  });

  it("forYou excluye las secciones de dudas (en la consulta y, por las dudas, en lo que vuelve)", async () => {
    const { repo } = fakeRepo({ skills: ["Docker"] });
    const asked: unknown[] = [];
    const items = [
      { ...forumItems[0], id_board: 121 },
      { ...forumItems[1], id_board: "121" },
      { ...forumItems[2], id_board: 7 },
    ];
    const service = ForumLibraryService(
      repo,
      async (limit, options) => (asked.push([limit, options]), items),
      { forYouExcludedBoardIds: () => [121] },
    );
    const feed = await service.forYou(1, 20);
    assert.deepEqual(asked, [[20, { excludeBoardIds: [121] }]]);
    assert.deepEqual(feed.emsg.map((i: any) => i.id_topic), ["3"]);
    // El hook de push (seguidos) no excluye nada: los temas de dudas también se siguen.
    asked.length = 0;
    await service.collectFollowedTopicReplyEvents();
    assert.deepEqual(asked, [[100, undefined]]);
  });

  it("collectFollowedTopicReplyEvents detecta y, con acknowledge, marca como avisado", async () => {
    const { repo, acks } = fakeRepo();
    const service = ForumLibraryService(repo, async () => forumItems);
    await service.add("following", 1, { topicId: 2, title: "Docker", snapshot: { replyCount: 1 } });
    await service.add("following", 9, { topicId: 3, title: "Kali", snapshot: { replyCount: 2 } });
    const events = await service.collectFollowedTopicReplyEvents({ acknowledge: true });
    // user9 escribió la última respuesta del tema 3: no se le avisa.
    assert.deepEqual(events.map((e) => [e.topicId, e.recipients]), [[2, [{ userId: 1, newReplies: 2 }]]]);
    assert.deepEqual(acks, [[2, 3]]);
    assert.deepEqual(await service.collectFollowedTopicReplyEvents(), []);
    assert.deepEqual(await service.getTopicFollowerUserIds(2), [1]);
  });
});
