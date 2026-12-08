import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import type { INotificationActions } from "../../core/inboxActions.js";
import type { ForumReplyInput, INotificationTriggers } from "../../core/triggers.js";

const authId = (req: Request) => (req as any).auth?.id;

const handle =
  (fn: (req: Request) => Promise<{ status?: number; msg: string; result: unknown }>) =>
  async (req: Request, res: Response) => {
    try {
      const { status = 200, msg, result } = await fn(req);
      SuccessResponse(res, status, msg, result);
    } catch (error) {
      ErrorResponse(res, error as Error);
    }
  };

const str = (value: unknown): string | null =>
  value == null || String(value).trim() === "" ? null : String(value).trim();

export const NotificationControllers = (
  actions: INotificationActions,
  triggers: INotificationTriggers,
) => ({
  list: handle(async (req) => ({
    msg: "Notificaciones obtenidas con éxito",
    result: await actions.list(authId(req), req.query as Record<string, unknown>),
  })),

  markRead: handle(async (req) => ({
    msg: "Notificación marcada como leída",
    result: await actions.markRead(authId(req), req.params.id),
  })),

  markAllRead: handle(async (req) => ({
    msg: "Notificaciones marcadas como leídas",
    result: await actions.markAllRead(authId(req)),
  })),

  getPreferences: handle(async (req) => ({
    msg: "Preferencias obtenidas con éxito",
    result: await actions.getPreferences(authId(req)),
  })),

  updatePreferences: handle(async (req) => ({
    msg: "Preferencias actualizadas",
    result: await actions.updatePreferences(authId(req), req.body),
  })),

  send: handle(async (req) => ({
    status: 201,
    msg: "Notificación enviada",
    result: await actions.send(req.body, authId(req)),
  })),

  history: handle(async (req) => ({
    msg: "Historial de notificaciones obtenido con éxito",
    result: await actions.history(req.query as Record<string, unknown>),
  })),

  forumReply: handle(async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const input: ForumReplyInput = {
      messageId: str(body.messageId) ?? "",
      topicId: str(body.topicId) ?? "",
      topicTitle: str(body.topicTitle),
      recipientEmail: str(body.recipientEmail),
      recipientUsername: str(body.recipientUsername),
      authorName: str(body.authorName),
      authorEmail: str(body.authorEmail),
    };
    if (!input.messageId || !input.topicId || (!input.recipientEmail && !input.recipientUsername)) {
      throw new CodedError(
        ERROR_CODES.NTF_INVALID_PAYLOAD,
        "Faltan messageId, topicId o el destinatario (recipientEmail / recipientUsername).",
        400,
      );
    }
    const sent = await triggers.onForumReply(input);
    return { msg: sent ? "Notificación enviada" : "Sin notificación", result: { sent } };
  }),
});
