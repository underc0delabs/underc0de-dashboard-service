import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectFollowedTopicReplyEvents } from "./followedTopicReplies.js";
import { ForumTopic } from "./forumTopic.js";

const topic = (topicId: number, replyCount: number, lastPosterName: string | null): ForumTopic => ({
  topicId,
  title: `Tema ${topicId}`,
  posterName: "autor",
  lastPosterName,
  replyCount,
  lastActivity: null,
  raw: {},
});

describe("hook de push: respuestas nuevas en temas seguidos", () => {
  it("avisa solo a quien tiene respuestas nuevas y no al que respondió", () => {
    const events = detectFollowedTopicReplyEvents(
      [
        { userId: 1, topicId: 10, lastKnownReplyCount: 2, username: "ana" },
        { userId: 2, topicId: 10, lastKnownReplyCount: 4, username: "beto" },
        { userId: 3, topicId: 10, lastKnownReplyCount: 1, username: "Carla" },
        { userId: 4, topicId: 20, lastKnownReplyCount: 5, username: "dani" },
        { userId: 5, topicId: 99, lastKnownReplyCount: 0, username: "eli" },
      ],
      [topic(10, 4, "carla"), topic(20, 5, "x")],
    );
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
      topicId: 10,
      title: "Tema 10",
      replyCount: 4,
      lastPosterName: "carla",
      recipients: [{ userId: 1, newReplies: 2 }],
    });
  });

  it("sin seguidores no hay eventos", () => {
    assert.deepEqual(detectFollowedTopicReplyEvents([], [topic(1, 3, "a")]), []);
  });
});
