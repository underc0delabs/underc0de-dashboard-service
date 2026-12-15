import type { DispatchRequest } from "./NotificationDispatcher.js";
import {
  BoardAccessRule,
  canMemberSeeBoard,
  ForumMemberAccess,
  isPublicBoard,
} from "./forumBoardAccess.js";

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
  /** Sección del mensaje (para los permisos de tableros privados/PRO). */
  boardId?: number;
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
  /**
   * Permisos de las secciones de este lote. Las públicas (member_groups con 0) se
   * avisan como siempre; las privadas/PRO, solo a quien las puede ver. Un mensaje
   * de una sección sin regla conocida no se avisa a nadie (falla cerrado). Sin
   * este mapa se asume que el lote ya viene filtrado a secciones públicas.
   */
  boardRules?: Map<number, BoardAccessRule>;
  /**
   * Secciones privadas/PRO: miembro del foro vinculado a cada usuario de la app
   * (SOLO ForumAccountLinks, ya validado contra date_registered) y sus grupos.
   */
  linkedMemberByUser?: Map<number, number>;
  memberAccess?: Map<number, ForumMemberAccess>;
}

/**
 * ¿Se le puede avisar a `userId` de un mensaje de una sección privada?
 * - Tiene que tener cuenta del foro vinculada (ForumAccountLinks; nunca por email o nombre).
 * - Si el aviso sale de un miembro puntual (mención, cita, autor del tema), el
 *   vínculo tiene que ser exactamente ese miembro.
 * - Ese miembro tiene que poder ver la sección con sus grupos reales.
 */
export const canNotifyPrivate = (
  input: Pick<PlanInput, "linkedMemberByUser" | "memberAccess">,
  userId: number,
  viaMemberId: number | null,
  rule: BoardAccessRule,
): boolean => {
  const linked = input.linkedMemberByUser?.get(userId);
  if (!linked || linked <= 0) return false;
  if (viaMemberId != null && linked !== viaMemberId) return false;
  return canMemberSeeBoard(input.memberAccess?.get(linked), rule);
};

export const planForumActivityNotifications = (input: PlanInput): ForumActivityNotification[] => {
  const best = new Map<string, ForumActivityNotification>();
  /**
   * "public": sección pública (se avisa como siempre). Sin reglas (llamada vieja)
   * se asume que el lote ya viene filtrado a secciones públicas. "unknown": con
   * reglas, una sección sin regla conocida no se avisa a nadie (ni a admins).
   */
  const ruleOf = (msg: ForumMessageForScan): "public" | "unknown" | BoardAccessRule => {
    if (!input.boardRules) return "public";
    const rule = msg.boardId != null ? input.boardRules.get(msg.boardId) : undefined;
    if (!rule) return "unknown";
    return isPublicBoard(rule) ? "public" : rule;
  };
  const consider = (
    userId: number | undefined,
    kind: ForumActivityKind,
    msg: ForumMessageForScan,
    posterUserId: number | undefined,
    viaMemberId: number | null,
  ) => {
    if (!userId || userId <= 0 || userId === posterUserId) return;
    // Sección privada/PRO: solo a quien la puede ver con su cuenta real del foro.
    const rule = ruleOf(msg);
    if (rule === "unknown") return;
    if (rule !== "public" && !canNotifyPrivate(input, userId, viaMemberId, rule)) return;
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
      if (memberId !== msg.posterId) consider(input.memberToUser.get(memberId), "mention", msg, posterUserId, memberId);
    }
    for (const quotedId of msg.quotedMessageIds) {
      const author = input.quotedAuthors.get(quotedId);
      if (author && author !== msg.posterId) consider(input.memberToUser.get(author), "quote", msg, posterUserId, author);
    }
    if (!msg.isFirst) {
      if (msg.topicStarterId > 0 && msg.topicStarterId !== msg.posterId) {
        consider(input.memberToUser.get(msg.topicStarterId), "reply", msg, posterUserId, msg.topicStarterId);
      }
      for (const userId of input.followersByTopic.get(msg.topicId) ?? []) {
        consider(userId, "follow", msg, posterUserId, null);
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
