import type { Audience } from "./audience.js";
import {
  isAllowedByPreferences,
  type NotificationType,
} from "./notificationTypes.js";
import type {
  CampaignSource,
  CampaignStats,
  NotificationStore,
  PushMessage,
  PushMessenger,
  RecipientRow,
} from "./ports.js";
import { isValidPushToken } from "./pushTokens.js";

/** Límite de FCM por llamada (sendEach / sendEachForMulticast). */
export const FCM_BATCH_SIZE = 500;
const INBOX_CHUNK_SIZE = 1000;

/**
 * Códigos con los que FCM indica que el token ya no sirve (app desinstalada,
 * token rotado o basura). Con otros errores (cuota, red, auth) el token se conserva.
 */
export const INVALID_TOKEN_ERROR_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

export type DispatchRequest = {
  type: NotificationType;
  title: string;
  body: string;
  targetId?: string | null;
  audience: Audience;
  /** Datos extra que se guardan en la bandeja (no viajan en el push). */
  data?: Record<string, unknown>;
  /**
   * Claves extra que SÍ viajan en el push (p. ej. forumMemberId de private_message).
   * No pueden pisar type, targetId ni notificationId.
   */
  pushData?: Record<string, string>;
  source: CampaignSource;
  createdBy?: number | null;
  /** Para disparadores automáticos: si ya se usó, no se envía de nuevo. */
  dedupeKey?: string | null;
};

export type DispatchResult = CampaignStats & {
  campaignId: number | null;
  skipped?: "duplicate";
};

const chunk = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/** Solo tokens con forma de FCM: un JWT u otra basura guardada en fcmToken no se manda. */
const cleanToken = (token: string | null | undefined): string | null => {
  const t = typeof token === "string" ? token.trim() : "";
  return isValidPushToken(t) ? t : null;
};

/** Destinatarios que aceptan este tipo según sus preferencias (sin repetir usuario). */
export const filterRecipientsByPreferences = (
  type: NotificationType,
  recipients: RecipientRow[],
): RecipientRow[] => {
  const seen = new Set<number>();
  const out: RecipientRow[] = [];
  for (const r of recipients) {
    if (seen.has(r.userId)) continue;
    seen.add(r.userId);
    if (isAllowedByPreferences(type, r.preferences)) out.push(r);
  }
  return out;
};

export const buildPushData = (
  type: NotificationType,
  targetId: string | null | undefined,
  notificationId: number,
  extra?: Record<string, string>,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (typeof value === "string") out[key] = value;
  }
  return {
    ...out,
    type,
    targetId: targetId == null ? "" : String(targetId),
    notificationId: String(notificationId),
  };
};

export interface INotificationDispatcher {
  dispatch(request: DispatchRequest): Promise<DispatchResult>;
}

export const NotificationDispatcher = (
  store: NotificationStore,
  messenger: PushMessenger,
  logger: Pick<Console, "info" | "warn" | "error"> = console,
): INotificationDispatcher => ({
  async dispatch(request) {
    const title = request.title.trim();
    const body = request.body.trim();
    const targetId =
      request.targetId == null || String(request.targetId).trim() === ""
        ? null
        : String(request.targetId).trim();

    const campaign = await store.createCampaign({
      title,
      body,
      type: request.type,
      targetId,
      audience: request.audience,
      source: request.source,
      createdBy: request.createdBy ?? null,
      dedupeKey: request.dedupeKey ?? null,
    });

    if (!campaign) {
      return {
        campaignId: null,
        skipped: "duplicate",
        status: "sent",
        recipientCount: 0,
        pushSentCount: 0,
        pushFailedCount: 0,
        invalidTokensRemoved: 0,
      };
    }

    const stats: CampaignStats = {
      status: "no_recipients",
      recipientCount: 0,
      pushSentCount: 0,
      pushFailedCount: 0,
      invalidTokensRemoved: 0,
    };

    try {
      const recipients = filterRecipientsByPreferences(
        request.type,
        await store.findRecipients(request.audience),
      );
      stats.recipientCount = recipients.length;

      if (recipients.length === 0) {
        await store.updateCampaign(campaign.id, stats);
        return { campaignId: campaign.id, ...stats };
      }

      const inboxData = { ...(request.data ?? {}), ...(request.pushData ?? {}), targetId };
      const notificationIdByUser = new Map<number, number>();
      for (const part of chunk(recipients, INBOX_CHUNK_SIZE)) {
        const created = await store.createInboxItems(
          part.map((r) => ({
            userId: r.userId,
            campaignId: campaign.id,
            type: request.type,
            title,
            body,
            data: inboxData,
          })),
        );
        for (const row of created) notificationIdByUser.set(row.userId, row.id);
      }

      // Un token por dispositivo: si dos cuentas comparten token, se envía una sola vez.
      const messages: Array<PushMessage & { userId: number }> = [];
      const usedTokens = new Set<string>();
      for (const r of recipients) {
        const notificationId = notificationIdByUser.get(r.userId);
        if (notificationId == null) continue;
        const data = buildPushData(request.type, targetId, notificationId, request.pushData);
        // Todos los dispositivos del usuario (antes solo el último que abrió la app).
        for (const raw of [r.fcmToken, ...(r.extraTokens ?? [])]) {
          const token = cleanToken(raw);
          if (!token || usedTokens.has(token)) continue;
          usedTokens.add(token);
          messages.push({ userId: r.userId, token, notification: { title, body }, data });
        }
      }

      if (messages.length === 0) {
        stats.status = "inbox_only";
        await store.updateCampaign(campaign.id, stats);
        return { campaignId: campaign.id, ...stats };
      }

      if (!messenger.isAvailable()) {
        logger.warn(
          "[NOTIFICATIONS] Firebase no está inicializado: se guardó la bandeja pero no se enviaron push.",
        );
        stats.status = "inbox_only";
        stats.pushFailedCount = messages.length;
        await store.updateCampaign(campaign.id, stats);
        return { campaignId: campaign.id, ...stats };
      }

      const invalid: Array<{ userId: number; token: string }> = [];
      for (const batch of chunk(messages, FCM_BATCH_SIZE)) {
        let results;
        try {
          results = await messenger.sendEach(
            batch.map(({ token, notification, data }) => ({ token, notification, data })),
          );
        } catch (error) {
          logger.error(
            "[NOTIFICATIONS] Falló el lote de FCM:",
            error instanceof Error ? error.message : error,
          );
          stats.pushFailedCount += batch.length;
          continue;
        }
        batch.forEach((msg, i) => {
          const result = results[i];
          if (result?.success) {
            stats.pushSentCount += 1;
            return;
          }
          stats.pushFailedCount += 1;
          if (result?.errorCode && INVALID_TOKEN_ERROR_CODES.has(result.errorCode)) {
            invalid.push({ userId: msg.userId, token: msg.token });
          }
        });
      }

      if (invalid.length > 0) {
        try {
          stats.invalidTokensRemoved = await store.clearInvalidTokens(invalid);
        } catch (error) {
          logger.error(
            "[NOTIFICATIONS] No se pudieron limpiar tokens inválidos:",
            error instanceof Error ? error.message : error,
          );
        }
      }

      stats.status =
        stats.pushFailedCount === 0
          ? "sent"
          : stats.pushSentCount === 0
            ? "failed"
            : "partial";
      await store.updateCampaign(campaign.id, stats);
      return { campaignId: campaign.id, ...stats };
    } catch (error) {
      stats.status = "failed";
      await store.updateCampaign(campaign.id, stats).catch(() => undefined);
      throw error;
    }
  },
});
