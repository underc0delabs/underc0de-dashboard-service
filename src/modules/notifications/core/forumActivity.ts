import type { DispatchRequest } from "./NotificationDispatcher.js";

/**
 * Avisos del foro leídos de su base: "te mencionaron", "te citaron", "te respondieron
 * tu tema" y "novedades en un tema que seguís". Lógica pura (sin E/S).
 *
 * Por cada mensaje nuevo, cada destinatario recibe UN solo aviso (el de más prioridad)
 * y nunca por un mensaje propio. Dentro de un mismo barrido se agrupa por usuario y
 * tema: si un tema recibió 5 respuestas, llega un aviso (el más reciente).
 */
export type ForumActivityKind = "mention" | "quote" | "reply" | "follow";

const PRIORITY: Record<ForumActivityKind, number> = { mention: 4, quote: 3, reply: 2, follow: 1 };

export interface ForumMessageForScan {
  messageId: number;
  topicId: number;
  posterId: number;
  posterName: string;
  /** Unix (segundos). */
  posterTime: number;
  isFirst: boolean;
  topicStarterId: number;
  topicTitle: string;
  /** Mensajes citados en el cuerpo (ids). */
  quotedMessageIds: number[];
}

export interface ForumActivityNotification {
  userId: number;
  kind: ForumActivityKind;
  topicId: number;
  messageId: number;
  authorName: string;
  topicTitle: string;
}

const MAX_QUOTES_PER_MESSAGE = 10;

/** Ids de mensaje citados: [quote ... link=msg=123 ...]. Solo dígitos, con tope. */
export const extractQuotedMessageIds = (body: string): number[] => {
  const ids = new Set<number>();
  const re = /\[quote\b[^\]]*?\blink=msg=(\d{1,10})/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body ?? "")) && ids.size < MAX_QUOTES_PER_MESSAGE) {
    const id = Number(match[1]);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  return [...ids];
};

/** SMF guarda asuntos y nombres con entidades HTML: se decodifican para el texto del push. */
export const decodeForumText = (value: string): string =>
  String(value ?? "")
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d{1,6});/g, (_m, code) => {
      const n = Number(code);
      return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&amp;/g, "&")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export interface PlanInput {
  messages: ForumMessageForScan[];
  /** Autor (miembro del foro) de cada mensaje citado. */
  quotedAuthors: Map<number, number>;
  /** Miembros mencionados en cada mensaje. */
  mentions: Map<number, number[]>;
  /** Usuarios de la app que siguen cada tema. */
  followersByTopic: Map<number, number[]>;
  /** Miembro del foro → usuario de la app. */
  memberToUser: Map<number, number>;
  nowUnix: number;
  /** Mensajes más viejos que esto no se avisan (p. ej. si el job estuvo caído). */
  maxAgeSeconds: number;
}

export const planForumActivityNotifications = (input: PlanInput): ForumActivityNotification[] => {
  const best = new Map<string, ForumActivityNotification>();
  const consider = (userId: number | undefined, kind: ForumActivityKind, msg: ForumMessageForScan, posterUserId: number | undefined) => {
    if (!userId || userId <= 0 || userId === posterUserId) return;
    const key = `${userId}:${msg.topicId}`;
    const current = best.get(key);
    const candidate: ForumActivityNotification = {
      userId,
      kind,
      topicId: msg.topicId,
      messageId: msg.messageId,
      authorName: decodeForumText(msg.posterName) || "Alguien",
      topicTitle: decodeForumText(msg.topicTitle),
    };
    if (
      !current ||
      PRIORITY[kind] > PRIORITY[current.kind] ||
      (PRIORITY[kind] === PRIORITY[current.kind] && msg.messageId > current.messageId)
    ) {
      best.set(key, candidate);
    }
  };

  for (const msg of input.messages) {
    if (input.nowUnix - msg.posterTime > input.maxAgeSeconds) continue;
    const posterUserId = msg.posterId > 0 ? input.memberToUser.get(msg.posterId) : undefined;
    for (const memberId of input.mentions.get(msg.messageId) ?? []) {
      if (memberId !== msg.posterId) consider(input.memberToUser.get(memberId), "mention", msg, posterUserId);
    }
    for (const quotedId of msg.quotedMessageIds) {
      const author = input.quotedAuthors.get(quotedId);
      if (author && author !== msg.posterId) consider(input.memberToUser.get(author), "quote", msg, posterUserId);
    }
    if (!msg.isFirst) {
      if (msg.topicStarterId > 0 && msg.topicStarterId !== msg.posterId) {
        consider(input.memberToUser.get(msg.topicStarterId), "reply", msg, posterUserId);
      }
      for (const userId of input.followersByTopic.get(msg.topicId) ?? []) {
        consider(userId, "follow", msg, posterUserId);
      }
    }
  }
  return [...best.values()];
};

const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

export const buildForumActivityRequest = (n: ForumActivityNotification): DispatchRequest => {
  const topic = truncate(n.topicTitle || "un tema", 80);
  const author = truncate(n.authorName, 40);
  const copy: Record<ForumActivityKind, { title: string; body: string }> = {
    mention: { title: "Te mencionaron en el foro", body: `${author} te mencionó en "${topic}".` },
    quote: { title: "Te citaron en el foro", body: `${author} citó tu mensaje en "${topic}".` },
    reply: { title: "Nueva respuesta a tu tema", body: `${author} respondió en "${topic}".` },
    follow: { title: "Novedades en un tema que seguís", body: `${author} respondió en "${topic}".` },
  };
  return {
    type: "forum_reply",
    title: copy[n.kind].title,
    body: truncate(copy[n.kind].body, 200),
    targetId: String(n.topicId),
    audience: { kind: "users", userIds: [n.userId] },
    data: { messageId: String(n.messageId), kind: n.kind },
    source: "auto",
    // Por mensaje y destinatario: correr el barrido dos veces no duplica.
    dedupeKey: `forum_reply:${n.messageId}:${n.userId}`,
  };
};
