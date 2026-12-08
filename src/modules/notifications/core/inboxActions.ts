import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { audienceLabel, parseAudience } from "./audience.js";
import type { INotificationDispatcher } from "./NotificationDispatcher.js";
import {
  isNotificationType,
  parsePreferencesInput,
  resolvePreferences,
  type NotificationPreferences,
} from "./notificationTypes.js";
import type { InboxStore } from "./ports.js";

export const DEFAULT_PAGE_COUNT = 20;
export const MAX_PAGE_COUNT = 100;
export const MAX_TITLE_LENGTH = 120;
export const MAX_BODY_LENGTH = 500;

/** page es el número de página (desde 0); page_count, el tamaño (1..100). */
export const parsePagination = (query: Record<string, unknown>) => {
  const rawCount = Number(query.page_count);
  const rawPage = Number(query.page);
  const limit =
    Number.isInteger(rawCount) && rawCount > 0
      ? Math.min(rawCount, MAX_PAGE_COUNT)
      : DEFAULT_PAGE_COUNT;
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 0;
  return { page, limit, offset: page * limit };
};

const requireUserId = (userId: unknown): number => {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new CodedError(
      ERROR_CODES.USR_NOT_FOUND,
      "La sesión no corresponde a un usuario de la app.",
      401,
    );
  }
  return id;
};

const invalidPayload = (message: string) =>
  new CodedError(ERROR_CODES.NTF_INVALID_PAYLOAD, message, 400);

/** Valida el body de POST /admin/notifications/send. */
export const parseSendInput = (body: unknown) => {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const text = typeof input.body === "string" ? input.body.trim() : "";
  if (!title) throw invalidPayload("El título es obligatorio.");
  if (!text) throw invalidPayload("El cuerpo es obligatorio.");
  if (title.length > MAX_TITLE_LENGTH) {
    throw invalidPayload(`El título admite hasta ${MAX_TITLE_LENGTH} caracteres.`);
  }
  if (text.length > MAX_BODY_LENGTH) {
    throw invalidPayload(`El cuerpo admite hasta ${MAX_BODY_LENGTH} caracteres.`);
  }
  const type = input.type == null || input.type === "" ? "generic" : input.type;
  if (!isNotificationType(type)) throw invalidPayload(`Tipo de notificación inválido: ${String(type)}.`);
  const rawTarget = input.targetId;
  const targetId =
    rawTarget == null || String(rawTarget).trim() === "" ? null : String(rawTarget).trim();
  if (targetId && targetId.length > 100) throw invalidPayload("targetId es demasiado largo.");
  if (type !== "generic" && !targetId) {
    throw invalidPayload("Para un tipo distinto de generic hay que indicar targetId.");
  }
  return { title, body: text, type, targetId, audience: parseAudience(input.audience) };
};

export const NotificationActions = (
  store: InboxStore,
  dispatcher: INotificationDispatcher,
) => ({
  async list(userId: unknown, query: Record<string, unknown>) {
    const id = requireUserId(userId);
    const { offset, limit } = parsePagination(query);
    return store.listForUser(id, offset, limit);
  },

  async markRead(userId: unknown, notificationId: unknown) {
    const id = requireUserId(userId);
    const nid = Number(notificationId);
    if (!Number.isInteger(nid) || nid <= 0) {
      throw new CodedError(ERROR_CODES.REQ_INVALID_ID, "Id de notificación inválido.", 400);
    }
    const item = await store.markRead(id, nid);
    if (!item) {
      throw new CodedError(ERROR_CODES.NTF_NOT_FOUND, "La notificación no existe.", 404);
    }
    return { item, unread: await store.countUnread(id) };
  },

  async markAllRead(userId: unknown) {
    const id = requireUserId(userId);
    const updated = await store.markAllRead(id);
    return { updated, unread: 0 };
  },

  async getPreferences(userId: unknown): Promise<NotificationPreferences> {
    const id = requireUserId(userId);
    return resolvePreferences(await store.getPreferences(id));
  },

  async updatePreferences(userId: unknown, body: unknown): Promise<NotificationPreferences> {
    const id = requireUserId(userId);
    const changes = parsePreferencesInput(body);
    const next = { ...resolvePreferences(await store.getPreferences(id)), ...changes };
    await store.savePreferences(id, next);
    return next;
  },

  async send(body: unknown, adminId: unknown) {
    const input = parseSendInput(body);
    const createdBy = Number(adminId);
    const result = await dispatcher.dispatch({
      ...input,
      source: "manual",
      createdBy: Number.isInteger(createdBy) && createdBy > 0 ? createdBy : null,
    });
    return { ...result, audience: audienceLabel(input.audience) };
  },

  async history(query: Record<string, unknown>) {
    const { offset, limit } = parsePagination(query);
    return store.listCampaigns(offset, limit);
  },
});

export type INotificationActions = ReturnType<typeof NotificationActions>;
