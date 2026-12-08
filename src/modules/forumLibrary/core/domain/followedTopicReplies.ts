import { ForumTopic } from "./forumTopic.js";

/**
 * Hook para las notificaciones "te respondieron en un tema que seguís".
 *
 * Cada fila de FollowedTopics guarda `lastKnownReplyCount` (las respuestas que
 * tenía el tema la última vez que se avisó, o cuando se empezó a seguir). Si el
 * listado del foro trae más respuestas que eso, hay respuestas nuevas para ese
 * seguidor. Quien escribió la última respuesta no se avisa a sí mismo.
 */

export interface FollowRowForReplies {
  userId: number;
  topicId: number;
  lastKnownReplyCount: number;
  /** Username de la app (para no avisarle al que respondió). */
  username: string | null;
}

export interface FollowedTopicReplyRecipient {
  userId: number;
  newReplies: number;
}

export interface FollowedTopicReplyEvent {
  topicId: number;
  title: string;
  replyCount: number;
  lastPosterName: string | null;
  recipients: FollowedTopicReplyRecipient[];
}

const same = (a: string | null, b: string | null) =>
  Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

export const detectFollowedTopicReplyEvents = (
  follows: FollowRowForReplies[],
  topics: ForumTopic[],
): FollowedTopicReplyEvent[] => {
  const topicById = new Map(topics.map((t) => [t.topicId, t]));
  const events = new Map<number, FollowedTopicReplyEvent>();

  for (const follow of follows) {
    const topic = topicById.get(follow.topicId);
    if (!topic) continue;
    const newReplies = topic.replyCount - (follow.lastKnownReplyCount ?? 0);
    if (newReplies <= 0) continue;
    if (same(follow.username, topic.lastPosterName)) continue;

    const event =
      events.get(topic.topicId) ??
      {
        topicId: topic.topicId,
        title: topic.title,
        replyCount: topic.replyCount,
        lastPosterName: topic.lastPosterName,
        recipients: [],
      };
    event.recipients.push({ userId: follow.userId, newReplies });
    events.set(topic.topicId, event);
  }

  return [...events.values()];
};
