import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { makeForumListFetcher } from "./forumListFetcher.js";
import { ForumLibraryService } from "./forumLibraryService.js";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("forumLibrary - origen del listado", () => {
  it("con base del foro: todas las secciones; sin base: el listado viejo", async () => {
    const calls: string[] = [];
    const deps = (configured: boolean) => ({
      isForumDbConfigured: () => configured,
      allBoards: async (n: number) => (calls.push(`all:${n}`), [{ id_topic: 1, id_board: 7 }]),
      legacy: async (n: number) => (calls.push(`legacy:${n}`), [{ id_topic: 2 }]),
    });
    assert.deepEqual(await makeForumListFetcher(deps(true))(50), [{ id_topic: 1, id_board: 7 }]);
    assert.deepEqual(await makeForumListFetcher(deps(false))(50), [{ id_topic: 2 }]);
    assert.deepEqual(calls, ["all:50", "legacy:50"]);
  });

  it("si la base falla, cae al listado viejo (sin filtrar el error al cliente)", async () => {
    const warnings: string[] = [];
    const fetcher = makeForumListFetcher({
      isForumDbConfigured: () => true,
      allBoards: async () => {
        throw Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
      },
      legacy: async () => [{ id_topic: 2 }],
      warn: (m) => warnings.push(m),
    });
    assert.deepEqual(await fetcher(10), [{ id_topic: 2 }]);
    assert.match(warnings[0], /ETIMEDOUT/);
  });

  it("'Para vos' y el hook de push funcionan con temas de varias secciones", async () => {
    const items = [
      { id_topic: 10, id_board: 121, board_name: "Dudas", subject: b64("Ayuda con Docker"), num_replies: 4, last_poster_name: "zeta" },
      { id_topic: 11, id_board: 33, board_name: "Redes", subject: b64("Wireshark avanzado"), num_replies: 9, last_poster_name: "zeta" },
    ];
    const follows = [{ userId: 1, topicId: 11, lastKnownReplyCount: 5, username: "user1" }];
    const repo: any = {
      getUserSkills: async () => ["Wireshark"],
      list: async () => [],
      listFollowsForTopics: async (ids: number[]) => follows.filter((f) => ids.includes(f.topicId)),
      acknowledgeReplies: async () => undefined,
    };
    const service = ForumLibraryService(repo, makeForumListFetcher({
      isForumDbConfigured: () => true,
      allBoards: async () => items,
      legacy: async () => [],
    }));
    const feed = await service.forYou(1, 20);
    assert.equal((feed.emsg[0] as any).id_topic, 11);
    assert.equal((feed.emsg[0] as any).board_name, "Redes");
    assert.equal((feed.emsg[0] as any).id_board, 33);
    const events = await service.collectFollowedTopicReplyEvents();
    assert.deepEqual(events.map((e) => [e.topicId, e.recipients]), [[11, [{ userId: 1, newReplies: 4 }]]]);
  });
});
