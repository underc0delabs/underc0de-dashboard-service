import test from "node:test";
import assert from "node:assert/strict";
import {
  CLEANUP_BATCH_SIZE,
  isCleanupCandidate,
  ORPHAN_UPLOAD_MAX_AGE_MS,
  orphanCutoff,
  runUploadsCleanup,
  type CleanupCandidateInput,
  type DiscardedUpload,
  type UploadsCleanupStore,
} from "./uploadsCleanup.js";

const NOW = new Date("2026-12-13T18:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 60 * 60 * 1000;

const row = (over: Partial<CleanupCandidateInput>): CleanupCandidateInput => ({
  postId: null,
  createdAt: ago(25 * HOUR),
  discardedAt: null,
  postStatus: null,
  ...over,
});

test("isCleanupCandidate: subida sin publicar más de 24 h, sí; menos, no", () => {
  assert.equal(isCleanupCandidate(row({ createdAt: ago(ORPHAN_UPLOAD_MAX_AGE_MS + 1000) }), NOW), true);
  assert.equal(isCleanupCandidate(row({ createdAt: ago(ORPHAN_UPLOAD_MAX_AGE_MS - 1000) }), NOW), false);
  assert.equal(isCleanupCandidate(row({ createdAt: ago(5 * 60 * 1000) }), NOW), false);
});

test("isCleanupCandidate: de una publicación borrada, sí (aunque sea reciente); visible u oculta, no", () => {
  assert.equal(isCleanupCandidate(row({ postId: 9, postStatus: "deleted", createdAt: ago(HOUR) }), NOW), true);
  for (const status of ["visible", "hidden_auto", "hidden_admin"]) {
    assert.equal(isCleanupCandidate(row({ postId: 9, postStatus: status, createdAt: ago(100 * HOUR) }), NOW), false, status);
  }
});

test("isCleanupCandidate: las ya marcadas no se vuelven a marcar", () => {
  assert.equal(isCleanupCandidate(row({ discardedAt: ago(HOUR) }), NOW), false);
  assert.equal(isCleanupCandidate(row({ postId: 3, postStatus: "deleted", discardedAt: ago(HOUR) }), NOW), false);
});

test("isCleanupCandidate: imagen de comentario: solo si el comentario o su publicación se borró", () => {
  const old = ago(100 * HOUR);
  assert.equal(isCleanupCandidate(row({ commentId: 7, commentStatus: "visible", commentPostStatus: "visible", createdAt: old }), NOW), false);
  assert.equal(isCleanupCandidate(row({ commentId: 7, commentStatus: "hidden_admin", commentPostStatus: "visible", createdAt: old }), NOW), false);
  assert.equal(isCleanupCandidate(row({ commentId: 7, commentStatus: "deleted", commentPostStatus: "visible", createdAt: ago(HOUR) }), NOW), true);
  assert.equal(isCleanupCandidate(row({ commentId: 7, commentStatus: "visible", commentPostStatus: "deleted", createdAt: ago(HOUR) }), NOW), true);
  assert.equal(isCleanupCandidate(row({ commentId: 7, commentStatus: "deleted", discardedAt: ago(HOUR) }), NOW), false);
});

test("orphanCutoff es ahora menos 24 h", () => {
  assert.equal(orphanCutoff(NOW).getTime(), NOW.getTime() - ORPHAN_UPLOAD_MAX_AGE_MS);
});

const fakeStore = (discarded: DiscardedUpload[]) => {
  const calls = { mark: [] as Array<{ cutoff: Date; limit: number }>, deleted: [] as number[], postponed: [] as number[], listLimit: 0 };
  const queue = [...discarded];
  const store: UploadsCleanupStore = {
    async markDiscardable(cutoff, _now, limit) {
      calls.mark.push({ cutoff, limit });
      return 2;
    },
    async listDiscarded(limit) {
      calls.listLimit = limit;
      return queue.slice(0, limit);
    },
    async deleteUpload(id) {
      calls.deleted.push(id);
    },
    async postpone(id) {
      calls.postponed.push(id);
    },
  };
  return { store, calls };
};

test("runUploadsCleanup: borra de Imgur y recién después la fila; si Imgur falla, la fila queda y se pospone", async () => {
  const { store, calls } = fakeStore([
    { id: 1, imgurDeleteHash: "hashOK1" },
    { id: 2, imgurDeleteHash: "hashFAIL" },
    { id: 3, imgurDeleteHash: null },
    { id: 4, imgurDeleteHash: "hashTHROW" },
  ]);
  const removed: string[] = [];
  const result = await runUploadsCleanup({
    store,
    now: () => NOW,
    logger: { warn: () => undefined },
    imgur: {
      async remove(hash) {
        removed.push(hash);
        if (hash === "hashTHROW") throw new Error("red");
        return hash !== "hashFAIL";
      },
    },
  });
  assert.deepEqual(removed, ["hashOK1", "hashFAIL", "hashTHROW"]);
  assert.deepEqual(calls.deleted, [1, 3]);
  assert.deepEqual(calls.postponed, [2, 4]);
  assert.deepEqual(result, { marked: 2, processed: 4, removed: 2, failed: 2 });
  assert.equal(calls.mark[0].cutoff.getTime(), NOW.getTime() - ORPHAN_UPLOAD_MAX_AGE_MS);
});

test("runUploadsCleanup: lotes chicos (50 por defecto)", async () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, imgurDeleteHash: `hash${i + 1}x` }));
  const { store, calls } = fakeStore(many);
  const result = await runUploadsCleanup({ store, now: () => NOW, imgur: { remove: async () => true } });
  assert.equal(CLEANUP_BATCH_SIZE, 50);
  assert.equal(calls.mark[0].limit, 50);
  assert.equal(calls.listLimit, 50);
  assert.equal(result.processed, 50);
  assert.equal(calls.deleted.length, 50);
});
