import { audienceFromLegacy } from "../../../notifications/core/audience.js";
import type { INotificationDispatcher } from "../../../notifications/core/NotificationDispatcher.js";
import IPushNotification from "../entities/IPushNotification.js";
import { IPushNotificationRepository } from "../repository/IPushNotificationRepository.js";

export interface ISavePushNotificationAction {
  execute: (body: IPushNotification) => Promise<any>;
}

/**
 * POST /notifications (panel viejo). Ahora pasa por el mismo envío que
 * POST /admin/notifications/send: crea la bandeja de cada usuario, respeta
 * preferencias, envía en lotes de 500 y limpia tokens inválidos.
 */
export const SavePushNotificationAction = (
  PushNotificationRepository: IPushNotificationRepository,
  dispatcher: INotificationDispatcher
): ISavePushNotificationAction => {
  return {
    execute: async (body) => {
      const result = await dispatcher.dispatch({
        type: "generic",
        title: String(body?.title ?? ""),
        body: String(body?.message ?? ""),
        audience: audienceFromLegacy(body?.audience, body?.userId),
        source: "manual",
        createdBy: Number(body?.createdBy) || null,
      });
      return result.campaignId != null
        ? PushNotificationRepository.getById(String(result.campaignId))
        : result;
    },
  };
};
