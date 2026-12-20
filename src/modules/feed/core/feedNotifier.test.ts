import test from "node:test";
import assert from "node:assert/strict";
import type { DispatchRequest } from "../../notifications/core/NotificationDispatcher.js";
import { buildFeedPush, FeedNotifier, feedPushBody } from "./feedNotifier.js";

const base = { recipientUserId: 2, actorUserId: 1, actorName: "Carbunco", postId: 10 };

test("texto corto y datos {type, postId, commentId}", () => {
  assert.equal(feedPushBody({ type: "feed_comment", actorName: "Carbunco" }), "Carbunco comentó tu publicación");
  assert.equal(feedPushBody({ type: "feed_mention", actorName: "X", where: "comment" }), "X te mencionó en un comentario");
  const push = buildFeedPush({ ...base, type: "feed_reply", commentId: 7 }, 0);
  assert.equal(push.title, "Underc0de");
  assert.deepEqual(push.pushData, { postId: "10", commentId: "7" });
  assert.deepEqual(push.audience, { kind: "users", userIds: [2] });
  assert.equal(push.type, "feed_reply");
});

test("no avisa al propio actor ni entre bloqueados; 1 cada 10 min por destinatario/publicación/tipo", async () => {
  const sent: DispatchRequest[] = [];
  let clock = 1_000_000;
  const notifier = FeedNotifier({
    dispatch: async (r) => {
      sent.push(r);
    },
    isBlockedBetween: async (a, b) => (a === 3 && b === 1) || (a === 1 && b === 3),
    now: () => clock,
  });
  assert.equal(await notifier.send({ ...base, type: "feed_comment", recipientUserId: 1 }), false);
  assert.equal(await notifier.send({ ...base, type: "feed_comment", recipientUserId: 3 }), false);
  assert.equal(await notifier.send({ ...base, type: "feed_comment" }), true);
  assert.equal(await notifier.send({ ...base, type: "feed_comment" }), false);
  assert.equal(await notifier.send({ ...base, type: "feed_mention" }), true, "otro tipo sí");
  assert.equal(await notifier.send({ ...base, type: "feed_comment", postId: 11 }), true, "otra publicación sí");
  clock += 10 * 60_000;
  assert.equal(await notifier.send({ ...base, type: "feed_comment" }), true);
  assert.equal(sent.length, 4);
  assert.ok(!sent.some((r) => r.body.includes("comentario:")));
});

test("solo imagen: el cuerpo lo dice; nunca incluye el texto", () => {
  assert.equal(feedPushBody({ type: "feed_reply", actorName: "Carbunco", imageOnly: true }), "Carbunco respondió tu comentario con una imagen");
  assert.equal(feedPushBody({ type: "feed_comment", actorName: "Carbunco", imageOnly: true }), "Carbunco comentó tu publicación con una imagen");
  assert.equal(feedPushBody({ type: "feed_reply", actorName: "Carbunco" }), "Carbunco respondió tu comentario");
});

test("si el envío falla, el anti-spam no se come el aviso", async () => {
  let fail = true;
  const sent: DispatchRequest[] = [];
  const notifier = FeedNotifier({
    dispatch: async (r) => {
      if (fail) throw new Error("fcm caído");
      sent.push(r);
    },
    isBlockedBetween: async () => false,
    now: () => 5_000_000,
  });
  await assert.rejects(notifier.send({ ...base, type: "feed_reply" }));
  fail = false;
  assert.equal(await notifier.send({ ...base, type: "feed_reply" }), true);
  assert.equal(sent.length, 1);
});
