import {
  fetchMessagePosterTimes,
  fetchTopicPosterTimes,
} from "./forumSmfDb.js";

type ForumListItem = Record<string, unknown> & { id_topic?: unknown };
type ForumReplyItem = Record<string, unknown> & { id_msg?: unknown };

const coercePositiveInt = (raw: unknown): number | null => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return null;
  }
  return Math.floor(n);
};

/**
 * Las fechas vienen de la base del foro (por túnel SSH). Si no responde, el listado
 * sale igual sin el dato extra: nunca rompe el foro de la app.
 */
const safeTimes = async (
  fetcher: (ids: number[]) => Promise<Map<number, number>>,
  ids: number[],
): Promise<Map<number, number>> => {
  try {
    return await fetcher(ids);
  } catch (error) {
    console.warn("[forum-db] sin fechas del foro:", (error as Error)?.message ?? error);
    return new Map();
  }
};

export const mergePosterTime = (
  item: Record<string, unknown>,
  fallbackSeconds: number | null,
): Record<string, unknown> => {
  const existing = coercePositiveInt(item.poster_time ?? item.last_post_time);
  if (existing != null) {
    return {
      ...item,
      poster_time: existing,
    };
  }

  if (fallbackSeconds != null) {
    return {
      ...item,
      poster_time: fallbackSeconds,
    };
  }

  return item;
};

export const enrichForumListItems = async (
  items: ForumListItem[],
): Promise<ForumListItem[]> => {
  if (!Array.isArray(items) || items.length === 0) {
    return items;
  }

  const topicIds = items
    .map((item) => coercePositiveInt(item.id_topic))
    .filter((id): id is number => id != null);

  const timestamps = await safeTimes(fetchTopicPosterTimes, topicIds);

  return items.map((item) => {
    const topicId = coercePositiveInt(item.id_topic);
    const fallback = topicId != null ? (timestamps.get(topicId) ?? null) : null;
    return mergePosterTime(item, fallback);
  });
};

export const enrichForumReplyItems = async (
  items: ForumReplyItem[],
): Promise<ForumReplyItem[]> => {
  if (!Array.isArray(items) || items.length === 0) {
    return items;
  }

  const messageIds = items
    .map((item) => coercePositiveInt(item.id_msg))
    .filter((id): id is number => id != null);

  const timestamps = await safeTimes(fetchMessagePosterTimes, messageIds);

  return items.map((item) => {
    const messageId = coercePositiveInt(item.id_msg);
    const fallback =
      messageId != null ? (timestamps.get(messageId) ?? null) : null;
    return mergePosterTime(item, fallback);
  });
};
