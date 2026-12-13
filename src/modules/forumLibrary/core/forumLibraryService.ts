import {
  FORUM_LIBRARY_MAX_ITEMS,
  ForumLibraryLimitException,
  ForumTopic,
  parseForumTopicInput,
  parseTopicId,
  toForumTopic,
} from "./domain/forumTopic.js";
import { buildInterestTerms, rankTopicsForYou } from "./domain/forYouFeed.js";
import {
  detectFollowedTopicReplyEvents,
  FollowedTopicReplyEvent,
} from "./domain/followedTopicReplies.js";
import type {
  ForumLibraryKind,
  IForumLibraryRepository,
} from "../infrastructure/repository/ForumLibraryRepository.js";

/**
 * Trae el listado crudo del foro (`?action=list`). `excludeBoardIds`: secciones (y sus
 * subsecciones) que no tienen que aparecer.
 */
export type ForumListFetcher = (
  limit: number,
  options?: { excludeBoardIds?: number[] },
) => Promise<Record<string, unknown>[]>;

export const FOR_YOU_DEFAULT_LIMIT = 50;
export const FOR_YOU_MAX_LIMIT = 100;

export const clampForYouLimit = (raw: unknown): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return FOR_YOU_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), FOR_YOU_MAX_LIMIT);
};

const toTopics = (items: Record<string, unknown>[]): ForumTopic[] =>
  items.map(toForumTopic).filter((t): t is ForumTopic => t !== null);

/** Sección del item crudo (0 si no la trae). */
const boardOf = (item: Record<string, unknown>): number => {
  const n = Number(item.id_board);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

export const ForumLibraryService = (
  repo: IForumLibraryRepository,
  fetchForumList: ForumListFetcher,
  opts: {
    /** Secciones que "Para vos" no muestra (las de dudas: FORUM_QUESTIONS_BOARD_IDS). */
    forYouExcludedBoardIds?: () => number[];
  } = {},
) => {
  const forYouExcluded = opts.forYouExcludedBoardIds ?? (() => []);
  const add = async (kind: ForumLibraryKind, userId: number, body: unknown) => {
    const input = parseForumTopicInput(body);
    const already = await repo.exists(kind, userId, input.topicId);
    if (!already && (await repo.count(kind, userId)) >= FORUM_LIBRARY_MAX_ITEMS) {
      throw new ForumLibraryLimitException();
    }
    return repo.upsert(kind, userId, input);
  };

  const remove = async (kind: ForumLibraryKind, userId: number, rawTopicId: unknown) => {
    const topicId = parseTopicId(rawTopicId);
    const removed = await repo.remove(kind, userId, topicId);
    return { topicId, removed: removed > 0 };
  };

  /** Intereses del miembro: skills + temas guardados/seguidos. */
  const interests = async (userId: number) => {
    const [skills, saved, following] = await Promise.all([
      repo.getUserSkills(userId),
      repo.list("saved", userId),
      repo.list("following", userId),
    ]);
    return {
      skills,
      savedTitles: saved.map((s) => s.title),
      followedTitles: following.map((f) => f.title),
      followedTopicIds: following.map((f) => f.topicId),
    };
  };

  return {
    list: (kind: ForumLibraryKind, userId: number) => repo.list(kind, userId),
    add,
    remove,

    async topicStatus(userId: number, rawTopicId: unknown) {
      const topicId = parseTopicId(rawTopicId);
      const [saved, following] = await Promise.all([
        repo.exists("saved", userId, topicId),
        repo.exists("following", userId, topicId),
      ]);
      return { topicId, saved, following };
    },

    interests,

    /**
     * Feed "Para vos". Devuelve los items crudos del foro (mismo formato que
     * /forum/list, así la app reutiliza su parser) ordenados, con
     * `for_you_score` y `for_you_matches` agregados.
     */
    async forYou(userId: number, rawLimit: unknown) {
      const limit = clampForYouLimit(rawLimit);
      const userInterests = await interests(userId);
      const terms = buildInterestTerms(userInterests);
      const excluded = forYouExcluded();
      const excludedSet = new Set(excluded);
      // La consulta ya las saca (con subsecciones); se vuelve a filtrar por las dudas.
      const items = (
        await fetchForumList(limit, excluded.length ? { excludeBoardIds: excluded } : undefined)
      ).filter((item) => !excludedSet.has(boardOf(item)));
      const ranked = rankTopicsForYou(
        toTopics(items),
        terms,
        new Set(userInterests.followedTopicIds),
      );
      return {
        personalized: ranked.personalized,
        // Skills primero (son las que eligió el miembro), después lo derivado de temas.
        interests: [...terms]
          .sort((a, b) => Number(b.source === "skill") - Number(a.source === "skill"))
          .map((t) => t.label)
          .slice(0, 20),
        emsg: ranked.items.map((s) => ({
          ...s.topic.raw,
          for_you_score: s.score,
          for_you_matches: s.matches,
        })),
      };
    },

    /**
     * HOOK PARA PUSH ("te respondieron en un tema que seguís").
     * Compara el listado del foro con lo ya avisado y devuelve, por tema, a
     * quién avisar. Con `acknowledge: true` marca esas respuestas como avisadas
     * (llamarlo así DESPUÉS de mandar los push, para no avisar dos veces).
     */
    async collectFollowedTopicReplyEvents(
      options: { acknowledge?: boolean; limit?: number } = {},
    ): Promise<FollowedTopicReplyEvent[]> {
      const topics = toTopics(await fetchForumList(clampForYouLimit(options.limit ?? FOR_YOU_MAX_LIMIT)));
      const follows = await repo.listFollowsForTopics(topics.map((t) => t.topicId));
      const events = detectFollowedTopicReplyEvents(follows, topics);
      if (options.acknowledge) {
        for (const event of events) {
          await repo.acknowledgeReplies(event.topicId, event.replyCount);
        }
      }
      return events;
    },

    /** Marca como avisadas las respuestas de un tema (para usar después de mandar el push). */
    acknowledgeFollowedTopicReplies: (topicId: number, replyCount: number) =>
      repo.acknowledgeReplies(parseTopicId(topicId), replyCount),

    /** Ids de usuarios que siguen un tema. */
    getTopicFollowerUserIds: (topicId: number) =>
      repo.getFollowerUserIds(parseTopicId(topicId)),
  };
};

export type IForumLibraryService = ReturnType<typeof ForumLibraryService>;
