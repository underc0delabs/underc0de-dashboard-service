import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { plainInline, sanitizeBbc } from "../../forumBrowse/core/domain/forumText.js";
import { safeAvatarUrl } from "../../forumBrowse/core/forumBrowseService.js";
import type { DispatchRequest } from "../../notifications/core/NotificationDispatcher.js";
import type { IForumPmApi } from "../infrastructure/forumPmApi.js";
import type { IPmGateway, ForumMemberCard } from "../infrastructure/smfPmGateway.js";
import type { AppUserCard, ISocialLookups } from "../infrastructure/socialLookups.js";
import {
  buildReplySubject,
  groupConversations,
  isoFromUnix,
  messagePreview,
  pageConversations,
  parseBefore,
  parseConversationsPage,
  parseForumMemberId,
  THREAD_PAGE_SIZE,
  validateMessageBody,
} from "./domain/messagesDomain.js";
import { buildPrivateMessagePush } from "./domain/privateMessagePush.js";

/**
 * Mensajes privados del foro desde la app. `appUserId` SIEMPRE sale del JWT ya
 * validado; el miembro del foro de quien pide, SOLO de ForumAccountLinks. Ningún
 * parámetro del cliente identifica a quien pide.
 */

export interface OtherUser {
  userId: number | null;
  forumMemberId: number;
  username: string;
  displayName: string;
  avatar: string | null;
}

export interface ConversationItem {
  otherUser: OtherUser;
  lastMessage: { id: number; preview: string; sentAt: string | null; fromMe: boolean };
  unread: number;
}

export interface ThreadResult {
  otherUser: OtherUser;
  canReply: boolean;
  items: Array<{ id: number; fromMe: boolean; body: string; sentAt: string | null }>;
  hasMore: boolean;
}

/** Cuántos PMs por lado se miran para armar la lista de conversaciones. */
export const CONVERSATION_INDEX_LIMIT = 3000;

export interface MessagesServiceDeps {
  pm: IPmGateway;
  api: IForumPmApi;
  social: ISocialLookups;
  notify: (request: DispatchRequest) => Promise<unknown>;
  log?: Pick<Console, "warn" | "error">;
}

export interface IMessagesService {
  conversations(appUserId: number, query: Record<string, unknown>): Promise<{ items: ConversationItem[]; hasMore: boolean }>;
  thread(appUserId: number, forumMemberIdRaw: unknown, query: Record<string, unknown>): Promise<ThreadResult>;
  send(appUserId: number, forumMemberIdRaw: unknown, body: unknown): Promise<{ id: number; sentAt: string }>;
  unreadCount(appUserId: number): Promise<{ unread: number }>;
}

const notLinked = () =>
  new CodedError(
    ERROR_CODES.MSG_FORUM_NOT_LINKED,
    "Tu cuenta no tiene una cuenta del foro vinculada",
    409,
  );

const unavailable = () =>
  new CodedError(ERROR_CODES.MSG_UNAVAILABLE, "Los mensajes no están disponibles en este momento", 503);

export const toOtherUser = (
  memberId: number,
  appUser: AppUserCard | undefined,
  member: ForumMemberCard | undefined,
): OtherUser => {
  if (appUser) {
    return {
      userId: appUser.userId,
      forumMemberId: memberId,
      username: appUser.username,
      displayName: appUser.displayName,
      avatar: appUser.avatar,
    };
  }
  const username = plainInline(member?.memberName ?? "", 80);
  return {
    userId: null,
    forumMemberId: memberId,
    username,
    displayName: plainInline(member?.realName ?? "", 80) || username,
    avatar: safeAvatarUrl(member?.avatar ?? null),
  };
};

export const MessagesService = (deps: MessagesServiceDeps): IMessagesService => {
  const log = deps.log ?? console;

  const myMember = async (appUserId: number): Promise<number> => {
    if (!deps.pm.isAvailable()) throw unavailable();
    const id = await deps.social.forumMemberOf(appUserId);
    if (id === null) throw notLinked();
    return id;
  };

  /** Lecturas del foro: si la base no responde, 503 claro (no un 500 con SQL). */
  const forum = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CodedError) throw error;
      log.error("[MESSAGES] Base del foro no disponible:", error instanceof Error ? error.message : error);
      throw unavailable();
    }
  };

  const canReplyTo = async (appUserId: number, other: AppUserCard | undefined) =>
    Boolean(other) && other!.userId !== appUserId && (await deps.social.areFriends(appUserId, other!.userId));

  return {
    async conversations(appUserId, query) {
      const me = await myMember(appUserId);
      const page = parseConversationsPage(query.page);
      const index = await forum(() => deps.pm.listIndex(me, CONVERSATION_INDEX_LIMIT));
      const { items, hasMore } = pageConversations(groupConversations(index, me), page);
      if (!items.length) return { items: [], hasMore: false };
      const others = items.map((c) => c.otherMemberId);
      const [pms, members, appUsers] = await Promise.all([
        forum(() => deps.pm.fetchVisiblePms(me, items.map((c) => c.lastPmId))),
        forum(() => deps.pm.members(others)),
        deps.social.appUsersByMembers(others),
      ]);
      const pmById = new Map(pms.map((p) => [p.pmId, p]));
      // La cuenta de la app de alguien solo se muestra si es amigo: sin eso, cualquiera
      // podría averiguar qué miembros del foro usan la app (y su nombre en la app).
      const friendIds = await deps.social.friendsAmong(
        appUserId,
        [...appUsers.values()].map((u) => u.userId),
      );
      const visibleAppUser = (memberId: number) => {
        const u = appUsers.get(memberId);
        return u && friendIds.has(u.userId) ? u : undefined;
      };
      return {
        items: items
          .filter((c) => pmById.has(c.lastPmId))
          .map((c) => {
            const pm = pmById.get(c.lastPmId)!;
            return {
              otherUser: toOtherUser(c.otherMemberId, visibleAppUser(c.otherMemberId), members.get(c.otherMemberId)),
              lastMessage: {
                id: pm.pmId,
                preview: messagePreview(pm.body),
                sentAt: isoFromUnix(pm.msgtime),
                fromMe: pm.fromMemberId === me,
              },
              unread: c.unread,
            };
          }),
        hasMore,
      };
    },

    async thread(appUserId, forumMemberIdRaw, query) {
      const me = await myMember(appUserId);
      const other = parseForumMemberId(forumMemberIdRaw, me);
      const before = parseBefore(query.before);
      const [rows, members, appUsers] = await Promise.all([
        forum(() => deps.pm.fetchThread(me, other, before, THREAD_PAGE_SIZE + 1)),
        forum(() => deps.pm.members([other])),
        deps.social.appUsersByMembers([other]),
      ]);
      const appUser = appUsers.get(other);
      const hasMore = rows.length > THREAD_PAGE_SIZE;
      const page = rows.slice(0, THREAD_PAGE_SIZE).reverse();

      // Al leer se marcan como leídos los recibidos de esta conversación (api-foro).
      try {
        if (await deps.pm.hasUnreadFrom(me, other)) {
          await deps.api.markRead({ member: me, fromMember: other });
        }
      } catch (error) {
        log.warn("[MESSAGES] No se pudieron marcar como leídos:", error instanceof Error ? error.message : error);
      }

      const canReply = await canReplyTo(appUserId, appUser);
      return {
        // Datos de la cuenta de la app solo entre amigos (ver conversations).
        otherUser: toOtherUser(other, canReply ? appUser : undefined, members.get(other)),
        canReply,
        items: page.map((pm) => ({
          id: pm.pmId,
          fromMe: pm.fromMemberId === me,
          body: sanitizeBbc(pm.body),
          sentAt: isoFromUnix(pm.msgtime),
        })),
        hasMore,
      };
    },

    async send(appUserId, forumMemberIdRaw, rawBody) {
      const me = await myMember(appUserId);
      const other = parseForumMemberId(forumMemberIdRaw, me);
      const body = validateMessageBody(rawBody);

      const appUser = (await deps.social.appUsersByMembers([other])).get(other);
      if (!(await canReplyTo(appUserId, appUser))) {
        throw new CodedError(ERROR_CODES.MSG_NOT_FRIENDS, "Solo podés mandar mensajes a tus amigos", 403);
      }

      let subject = buildReplySubject(null);
      try {
        subject = buildReplySubject(await deps.pm.lastSubjectBetween(me, other));
      } catch {
        // Sin el asunto anterior se usa el asunto por defecto.
      }

      const result = await deps.api.send({ fromMember: me, toMember: other, subject, body }).catch((error) => {
        log.error("[MESSAGES] api-foro pm_send falló:", error instanceof Error ? error.message : error);
        return { ok: false as const, reason: "failed" as const };
      });
      if (!result.ok) {
        if (result.reason === "ignored") {
          throw new CodedError(ERROR_CODES.MSG_RECIPIENT_REJECTS, "Esta persona no recibe tus mensajes privados", 403);
        }
        if (result.reason === "forbidden") {
          throw new CodedError(
            ERROR_CODES.MSG_FORUM_FORBIDDEN,
            "Tu cuenta del foro no puede enviar mensajes privados",
            403,
          );
        }
        throw new CodedError(ERROR_CODES.MSG_SEND_FAILED, "No se pudo enviar el mensaje. Probá de nuevo.", 502);
      }

      // Push al destinatario (sin bloquear la respuesta). El cron usa la misma clave: no duplica.
      void (async () => {
        const sender = await deps.social.appUser(appUserId);
        await deps.notify(
          buildPrivateMessagePush({
            pmId: result.pmId,
            recipientUserId: appUser!.userId,
            senderMemberId: me,
            senderName: sender?.displayName || sender?.username || "",
            body,
          }),
        );
      })().catch((error) => {
        log.warn("[MESSAGES] No se pudo enviar la push del PM:", error instanceof Error ? error.message : error);
      });

      return { id: result.pmId, sentAt: isoFromUnix(result.msgtime) ?? new Date().toISOString() };
    },

    async unreadCount(appUserId) {
      const me = await myMember(appUserId);
      return { unread: await forum(() => deps.pm.countUnread(me)) };
    },
  };
};
