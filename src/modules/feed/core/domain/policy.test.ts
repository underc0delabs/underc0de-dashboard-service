import test from "node:test";
import assert from "node:assert/strict";
import {
  assertPostHasContent,
  banUntil,
  canDeleteComment,
  isBanActive,
  isViewable,
  parseBanInput,
  parseId,
  emptyReactionCounts,
  parseReaction,
  parseReactionFilter,
  parseReportInput,
  REACTIONS,
  reactionCountsView,
  parseUploadIds,
  pinnedMark,
  resolveReplyParentId,
  resolveShareTargetId,
  shouldAutoHide,
  withPinnedFirst,
} from "./policy.js";

const code = (c: string) => (e: any) => e.code === c;

test("parseId es estricto", () => {
  assert.equal(parseId("12"), 12);
  assert.equal(parseId(7), 7);
  for (const bad of ["12abc", "1e3", "-1", "0", "", "99999999999", null, {}, "1.5"]) {
    assert.throws(() => parseId(bad), code("UC-FEED-002"));
  }
});

test("visibilidad: solo visible, autor activo y sin bloqueo", () => {
  const viewer = { userId: 1, blockedUserIds: new Set([9]) };
  assert.equal(isViewable({ status: "visible", authorActive: true, authorUserId: 2 }, viewer), true);
  assert.equal(isViewable({ status: "hidden_auto", authorActive: true, authorUserId: 2 }, viewer), false);
  assert.equal(isViewable({ status: "hidden_admin", authorActive: true, authorUserId: 1 }, viewer), false, "ni el autor ve lo oculto");
  assert.equal(isViewable({ status: "deleted", authorActive: true, authorUserId: 2 }, viewer), false);
  assert.equal(isViewable({ status: "visible", authorActive: false, authorUserId: 2 }, viewer), false);
  assert.equal(isViewable({ status: "visible", authorActive: true, authorUserId: 9 }, viewer), false, "bloqueado");
});

test("auto-oculto con 3 reportantes distintos, solo si estaba visible", () => {
  assert.equal(shouldAutoHide("visible", 2), false);
  assert.equal(shouldAutoHide("visible", 3), true);
  assert.equal(shouldAutoHide("visible", 5), true);
  assert.equal(shouldAutoHide("hidden_admin", 3), false);
  assert.equal(shouldAutoHide("deleted", 10), false);
});

test("compartir un compartido comparte el original", () => {
  assert.equal(resolveShareTargetId({ id: 10, sharedPostId: 9 }), 9);
  assert.equal(resolveShareTargetId({ id: 9, sharedPostId: null }), 9);
});

test("responder a una respuesta cuelga del comentario de primer nivel", () => {
  assert.equal(resolveReplyParentId({ id: 5, parentCommentId: 2 }), 2);
  assert.equal(resolveReplyParentId({ id: 2, parentCommentId: null }), 2);
});

test("borrar comentario: su autor o el de la publicación", () => {
  assert.equal(canDeleteComment(1, { authorUserId: 1 }, { authorUserId: 2 }), true);
  assert.equal(canDeleteComment(2, { authorUserId: 1 }, { authorUserId: 2 }), true);
  assert.equal(canDeleteComment(3, { authorUserId: 1 }, { authorUserId: 2 }), false);
});

test("fijadas: la global gana, va primera en la primera página y no se repite", () => {
  const d = new Date();
  assert.equal(pinnedMark({ globalPinnedAt: d, profilePinnedAt: d }), "global");
  assert.equal(pinnedMark({ globalPinnedAt: null, profilePinnedAt: d }), "profile");
  assert.equal(pinnedMark({ globalPinnedAt: null, profilePinnedAt: null }), null);
  const items = [{ id: 3 }, { id: 2 }, { id: 1 }];
  assert.deepEqual(withPinnedFirst({ id: 2 }, items, true).map((i) => i.id), [2, 3, 1]);
  assert.deepEqual(withPinnedFirst({ id: 2 }, items, false).map((i) => i.id), [3, 2, 1]);
  assert.deepEqual(withPinnedFirst(null, items, true).map((i) => i.id), [3, 2, 1]);
});

test("una publicación vacía solo vale si tiene imágenes o es un compartido", () => {
  assert.throws(() => assertPostHasContent("", 0, false), code("UC-FEED-001"));
  assertPostHasContent("", 1, false);
  assertPostHasContent("", 0, true);
  assertPostHasContent("hola", 0, false);
});

test("uploadIds: lista de hasta 4 ids distintos", () => {
  assert.equal(parseUploadIds(undefined), undefined);
  assert.deepEqual(parseUploadIds(null), []);
  assert.deepEqual(parseUploadIds([1, 2]), [1, 2]);
  for (const bad of [[1, 2, 3, 4, 5], [1, 1], ["1"], [0], "1,2", [1.5]]) {
    assert.throws(() => parseUploadIds(bad), code("UC-FEED-006"));
  }
});

test("reacciones válidas", () => {
  assert.equal(parseReaction("fire"), "fire");
  assert.throws(() => parseReaction("love"), code("UC-FEED-008"));
  assert.throws(() => parseReaction(undefined), code("UC-FEED-008"));
  for (const ok of ["up", "fire", "wow", "ok", "heart", "laugh", "oh", "sad", "angry", "clap"]) {
    assert.equal(parseReaction(ok), ok);
  }
  for (const bad of ["UP", " up", "up ", "toString", "__proto__", "constructor", "👍", 1, null, {}, ["up"], "x".repeat(9)]) {
    assert.throws(() => parseReaction(bad), code("UC-FEED-008"));
  }
});

test("reacciones: las 4 originales siguen primero y todas entran en VARCHAR(8)", () => {
  assert.deepEqual(REACTIONS.slice(0, 4), ["up", "fire", "wow", "ok"]);
  assert.equal(new Set(REACTIONS).size, REACTIONS.length);
  for (const r of REACTIONS) assert.ok(/^[a-z]{1,8}$/.test(r), r);
  const empty = emptyReactionCounts();
  assert.deepEqual(Object.keys(empty), [...REACTIONS]);
  assert.ok(Object.values(empty).every((n) => n === 0));
});

test("conteos: solo claves conocidas y números válidos", () => {
  const view = reactionCountsView({ up: 2, heart: 1, bogus: 9, __proto__: 3, sad: -1, clap: 1.5 } as any);
  assert.equal(view.up, 2);
  assert.equal(view.heart, 1);
  assert.equal(view.sad, 0);
  assert.equal(view.clap, 0);
  assert.equal((view as any).bogus, undefined);
  assert.deepEqual(Object.keys(view), [...REACTIONS]);
  assert.deepEqual(reactionCountsView(undefined), emptyReactionCounts());
});

test("filtro de quién reaccionó", () => {
  assert.equal(parseReactionFilter(undefined), null);
  assert.equal(parseReactionFilter(""), null);
  assert.equal(parseReactionFilter("laugh"), "laugh");
  assert.throws(() => parseReactionFilter("love"), code("UC-FEED-008"));
  assert.throws(() => parseReactionFilter(["up"]), code("UC-FEED-008"));
});

test("reportes: tipo, motivo, id y nota de hasta 300", () => {
  assert.deepEqual(parseReportInput({ targetType: "post", targetId: 3, reason: "spam" }), {
    targetType: "post",
    targetId: 3,
    reason: "spam",
    note: null,
  });
  assert.equal(parseReportInput({ targetType: "comment", targetId: "4", reason: "otro", note: " ver " }).note, "ver");
  for (const bad of [
    { targetType: "user", targetId: 1, reason: "spam" },
    { targetType: "post", targetId: 1, reason: "feo" },
    { targetType: "post", targetId: "x", reason: "spam" },
    { targetType: "post", targetId: 1, reason: "spam", note: "a".repeat(301) },
    null,
  ]) {
    assert.throws(() => parseReportInput(bad), code("UC-FEED-009"));
  }
});

test("suspensiones: días 1–3650 o null, motivo obligatorio ≤300, vigencia", () => {
  assert.deepEqual(parseBanInput({ userId: 5, days: 7, reason: "spam" }), { userId: 5, days: 7, reason: "spam" });
  assert.equal(parseBanInput({ userId: 5, days: null, reason: "x" }).days, null);
  for (const bad of [
    { userId: 5, days: 0, reason: "x" },
    { userId: 5, days: 3651, reason: "x" },
    { userId: 5, days: 1.5, reason: "x" },
    { userId: 5, days: "7", reason: "x" },
    { userId: 5, days: 1, reason: "" },
    { userId: 5, days: 1, reason: "a".repeat(301) },
    { userId: "abc", days: 1, reason: "x" },
  ]) {
    assert.throws(() => parseBanInput(bad), code("UC-FEED-013"));
  }
  const now = new Date("2026-12-13T00:00:00Z");
  assert.equal(banUntil(null, now), null);
  assert.equal(banUntil(2, now)?.toISOString(), "2026-12-15T00:00:00.000Z");
  assert.equal(isBanActive({ until: null, liftedAt: null }, now), true);
  assert.equal(isBanActive({ until: new Date("2026-12-14T00:00:00Z"), liftedAt: null }, now), true);
  assert.equal(isBanActive({ until: new Date("2026-12-12T00:00:00Z"), liftedAt: null }, now), false);
  assert.equal(isBanActive({ until: null, liftedAt: now }, now), false);
});
