import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { appUserIdOf, MyTopics } from "./myTopics.js";
import type { IForumBrowseService } from "./forumBrowseService.js";

const setup = (links: Record<number, number>) => {
  const lookups: number[] = [];
  const served: unknown[][] = [];
  const service = {
    async memberTopics(...args: unknown[]) {
      served.push(args);
      return { items: [], page: Number((args[1] as any).page), hasMore: false };
    },
  } as unknown as IForumBrowseService;
  const handler = MyTopics({
    service,
    forumMemberOf: async (id) => (lookups.push(id), links[id] ?? null),
  });
  return { handler, lookups, served };
};

describe("forum my-topics", () => {
  it("sin usuario de la app válido: 401 y no consulta nada", async () => {
    const { handler, lookups } = setup({ 5: 50 });
    for (const auth of [
      undefined,
      {},
      { id: "5", isDashboardUser: true },
      { id: "5", isNewUser: true },
      { id: "abc" },
      { id: "-5" },
      { id: ["5"] as unknown },
    ]) {
      await assert.rejects(handler(auth as any, {}), (e: any) => e.status === 401);
    }
    assert.deepEqual(lookups, []);
  });

  it("usa SOLO el vínculo de la cuenta del token (ignora member/user/email de la query)", async () => {
    const { handler, lookups, served } = setup({ 5: 50, 6: 60 });
    const viewer = { pro: true };
    const res = await handler(
      { id: 5 },
      { page: "2", member: "60", memberId: "60", userId: "6", email: "x@y.z", username: "otro" },
      viewer,
    );
    assert.deepEqual(lookups, [5]);
    assert.deepEqual(served, [[50, { page: "2" }, viewer]]);
    assert.equal(res.linked, true);
    assert.equal(res.page, 2);
  });

  it("cuenta sin vínculo con el foro: vacío con linked=false", async () => {
    const { handler, served } = setup({});
    assert.deepEqual(await handler({ id: "9" }, {}), { items: [], page: 1, hasMore: false, linked: false });
    assert.deepEqual(served, []);
  });

  it("página inválida: 400", async () => {
    const { handler } = setup({ 5: 50 });
    await assert.rejects(handler({ id: "5" }, { page: "999" }), (e: any) => e.status === 400);
  });

  it("appUserIdOf", () => {
    assert.equal(appUserIdOf({ id: "12" }), 12);
    assert.equal(appUserIdOf({ id: 12 }), 12);
    assert.equal(appUserIdOf({ id: "0" }), null);
    assert.equal(appUserIdOf({ id: "1e3" }), null);
  });
});
