import type { DispatchRequest } from "../../../notifications/core/NotificationDispatcher.js";
import { messagePreview } from "./messagesDomain.js";

/**
 * Push de PM nuevo. La misma clave de deduplicación la usan el envío desde la app y
 * el cron que mira los PMs que llegan desde la web: el que llega segundo no vuelve a
 * avisar (PushNotifications.dedupeKey es único).
 */
export const privateMessageDedupeKey = (pmId: number, recipientUserId: number) =>
  `private_message:${pmId}:${recipientUserId}`;

const oneLine = (text: string, max: number) => {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= max ? clean : `${chars.slice(0, max - 1).join("")}…`;
};

export const buildPrivateMessagePush = (input: {
  pmId: number;
  recipientUserId: number;
  senderMemberId: number;
  senderName: string;
  /** Cuerpo del PM (BBCode/entidades como lo guarda SMF, o el texto que se mandó). */
  body: string;
}): DispatchRequest => {
  const name = oneLine(input.senderName || "un amigo", 60) || "un amigo";
  const preview = messagePreview(input.body) || "Te mandaron un mensaje privado";
  return {
    type: "private_message",
    title: `Nuevo mensaje de ${name}`,
    body: preview,
    targetId: String(input.senderMemberId),
    audience: { kind: "users", userIds: [input.recipientUserId] },
    data: { pmId: String(input.pmId) },
    pushData: { forumMemberId: String(input.senderMemberId) },
    source: "auto",
    dedupeKey: privateMessageDedupeKey(input.pmId, input.recipientUserId),
  };
};
