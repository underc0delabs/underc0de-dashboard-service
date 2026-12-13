import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { boardIdsOfTree, buildForumStats, MyForumStatsHandler, type ForumStatsRaw } from "./myForumStats.js";

const raw = (over: Partial<ForumStatsRaw> = {}): ForumStatsRaw => ({
  lastLogin: 1_797_000_000,
  messageCount: 120,
  topicsStarted: 20,
  reputation: 345,
  lastPost: { topicId: 77, boardId: 3, subject: "Hola &amp; chau", posterTime: 1_796_000_000, topicApproved: true },
  ...over,
});

describe("forum stats: buildForumStats", () => {
  it("calcula respuestas, reputación y fechas", () => {
    const s = buildForumStats(raw(), new Set([3]));
    assert.equal(s.linked, true);
    assert.equal(s.replies, 100);
    assert.equal(s.reputation, 345);
    assert.equal(s.lastActivityAt, new Date(1_797_000_000 * 1000).toISOString());
    assert.deepEqual(s.lastPost, {
      at: new Date(1_796_000_000 * 1000).toISOString(),
      topicId: 77,
      subject: "Hola & chau",
    });
  });

  it("último mensaje en sección no pública o tema sin aprobar: solo la fecha", () => {
    const priv = buildForumStats(raw(), new Set([9]));
    assert.equal(priv.lastPost?.topicId, null);
    assert.equal(priv.lastPost?.subject, null);
    assert.ok(priv.lastPost?.at);
    const unapproved = buildForumStats(
      raw({ lastPost: { topicId: 77, boardId: 3, subject: "x", posterTime: 1_796_000_000, topicApproved: false } }),
      new Set([3]),
    );
    assert.equal(unapproved.lastPost?.topicId, null);
  });

  it("sin datos: nulls, y respuestas nunca negativas", () => {
    const s = buildForumStats(raw({ lastLogin: 0, messageCount: 3, topicsStarted: 5, reputation: null, lastPost: null }), new Set());
    assert.equal(s.replies, 0);
    assert.equal(s.reputation, null);
    assert.equal(s.lastPost, null);
    assert.equal(s.lastActivityAt, null);
  });
});

describe("forum stats: boardIdsOfTree", () => {
  it("junta secciones y subsecciones", () => {
    const node = (id: number, children: any[] = []) => ({ id, name: "", description: "", topics: 0, posts: 0, canPost: true, canReply: true, children });
    const ids = boardIdsOfTree([{ id: 1, name: "c", boards: [node(3, [node(4, [node(5)])]), node(6)] }]);
    assert.deepEqual([...ids].sort((a, b) => a - b), [3, 4, 5, 6]);
  });
});

describe("forum stats: handler", () => {
  const setup = (links: Record<number, number>) => {
    let t = 0;
    const fetched: number[] = [];
    const handler = MyForumStatsHandler({
      forumMemberOf: async (id) => links[id] ?? null,
      fetchRaw: async (memberId) => (fetched.push(memberId), raw()),
      publicBoardIds: async () => new Set([3]),
      now: () => t,
      cacheMs: 1000,
    });
    return { handler, fetched, advance: (ms: number) => (t += ms) };
  };

  it("sin usuario válido: 401 y no consulta", async () => {
    const { handler, fetched } = setup({ 5: 50 });
    for (const auth of [undefined, {}, { id: "5", isDashboardUser: true }, { id: "5", isNewUser: true }, { id: "x" }]) {
      await assert.rejects(handler(auth as any), (e: any) => e.status === 401 || e.statusCode === 401 || /autorizado/i.test(e.message));
    }
    assert.deepEqual(fetched, []);
  });

  it("sin vínculo del foro: linked false", async () => {
    const { handler, fetched } = setup({});
    const s = await handler({ id: "5" });
    assert.equal(s.linked, false);
    assert.deepEqual(fetched, []);
  });

  it("usa el miembro del vínculo y cachea por usuario", async () => {
    const { handler, fetched, advance } = setup({ 5: 50 });
    assert.equal((await handler({ id: 5 })).replies, 100);
    await handler({ id: "5" });
    assert.deepEqual(fetched, [50]);
    advance(1001);
    await handler({ id: "5" });
    assert.deepEqual(fetched, [50, 50]);
  });
});
