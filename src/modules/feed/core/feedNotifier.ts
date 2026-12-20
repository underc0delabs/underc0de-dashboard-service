import type { DispatchRequest } from "../../notifications/core/NotificationDispatcher.js";
import { PUSH_THROTTLE_MS, pushThrottleBucket } from "./domain/policy.js";

export type FeedPushType = "feed_comment" | "feed_reply" | "feed_share" | "feed_mention";

export type FeedPushEvent = {
  type: FeedPushType;
  recipientUserId: number;
  actorUserId: number;
  actorName: string;
  postId: number;
  commentId?: number | null;
  /** Solo para feed_mention: dónde fue la mención. */
  where?: "post" | "comment";
  /** Comentario o respuesta sin texto, solo con imagen. */
  imageOnly?: boolean;
};

const oneLine = (text: string, max: number) => {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= max ? clean : `${chars.slice(0, max - 1).join("")}…`;
};

/** Cuerpo corto, sin el texto del comentario ni de la publicación. */
export const feedPushBody = (e: Pick<FeedPushEvent, "type" | "actorName" | "where" | "imageOnly">): string => {
  const name = oneLine(e.actorName || "Alguien", 60) || "Alguien";
  const withImage = e.imageOnly ? " con una imagen" : "";
  switch (e.type) {
    case "feed_comment":
      return `${name} comentó tu publicación${withImage}`;
    case "feed_reply":
      return `${name} respondió tu comentario${withImage}`;
    case "feed_share":
      return `${name} compartió tu publicación`;
    case "feed_mention":
      return e.where === "comment" ? `${name} te mencionó en un comentario` : `${name} te mencionó en una publicación`;
  }
};

export const buildFeedPush = (e: FeedPushEvent, now: number): DispatchRequest => ({
  type: e.type,
  title: "Underc0de",
  body: feedPushBody(e),
  targetId: String(e.postId),
  audience: { kind: "users", userIds: [e.recipientUserId] },
  data: { postId: String(e.postId), ...(e.commentId ? { commentId: String(e.commentId) } : {}) },
  pushData: { postId: String(e.postId), ...(e.commentId ? { commentId: String(e.commentId) } : {}) },
  source: "auto",
  // Respaldo persistente del anti-spam (PushNotifications.dedupeKey es único).
  dedupeKey: `feed:${e.type}:${e.recipientUserId}:${e.postId}:${pushThrottleBucket(now)}`,
});

/**
 * Avisos del feed: nunca al propio actor ni entre usuarios bloqueados, y como máximo
 * 1 por (destinatario, publicación, tipo) cada 10 minutos. No bloquea la respuesta: los
 * errores se loguean y listo.
 */
export const FeedNotifier = (deps: {
  dispatch: (request: DispatchRequest) => Promise<unknown>;
  isBlockedBetween: (a: number, b: number) => Promise<boolean>;
  now?: () => number;
  logger?: Pick<Console, "warn">;
  maxKeys?: number;
}) => {
  const now = deps.now ?? Date.now;
  const logger = deps.logger ?? console;
  const maxKeys = deps.maxKeys ?? 50_000;
  const lastSent = new Map<string, number>();

  const shouldSend = (key: string, at: number): boolean => {
    const prev = lastSent.get(key);
    if (prev !== undefined && at - prev < PUSH_THROTTLE_MS) return false;
    lastSent.delete(key);
    if (lastSent.size >= maxKeys) {
      for (const [k, t] of lastSent) if (at - t >= PUSH_THROTTLE_MS) lastSent.delete(k);
      while (lastSent.size >= maxKeys) {
        const oldest = lastSent.keys().next().value;
        if (oldest === undefined) break;
        lastSent.delete(oldest);
      }
    }
    lastSent.set(key, at);
    return true;
  };

  const send = async (e: FeedPushEvent): Promise<boolean> => {
    if (!Number.isSafeInteger(e.recipientUserId) || e.recipientUserId <= 0) return false;
    if (e.recipientUserId === e.actorUserId) return false;
    if (await deps.isBlockedBetween(e.recipientUserId, e.actorUserId)) return false;
    const at = now();
    const key = `${e.recipientUserId}:${e.postId}:${e.type}`;
    if (!shouldSend(key, at)) return false;
    try {
      await deps.dispatch(buildFeedPush(e, at));
    } catch (error) {
      // Si el envío falló, el anti-spam no cuenta este intento: el próximo aviso sale.
      if (lastSent.get(key) === at) lastSent.delete(key);
      throw error;
    }
    return true;
  };

  return {
    send,
    /** Fire and forget. */
    notify(events: FeedPushEvent[]): void {
      const seen = new Set<string>();
      for (const e of events) {
        const k = `${e.recipientUserId}:${e.type}`;
        if (seen.has(k)) continue;
        seen.add(k);
        send(e).catch((error) => logger.warn("[feed-push] error:", error instanceof Error ? error.message : error));
      }
    },
  };
};

export type IFeedNotifier = ReturnType<typeof FeedNotifier>;
