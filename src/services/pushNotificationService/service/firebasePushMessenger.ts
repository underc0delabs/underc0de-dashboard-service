import type {
  PushMessage,
  PushMessenger,
  PushSendResult,
} from "../../../modules/notifications/core/ports.js";
import { firebaseMessaging } from "./firebaseAdmin.js";

/**
 * Envío de push con firebase-admin. Usa messaging.sendEach (hasta 500 mensajes por
 * llamada, igual que sendEachForMulticast) porque cada destinatario lleva su propio
 * notificationId en `data`, y un multicast manda el mismo payload a todos.
 */
export const firebasePushMessenger = (): PushMessenger => ({
  isAvailable() {
    try {
      firebaseMessaging();
      return true;
    } catch {
      return false;
    }
  },

  async sendEach(messages: PushMessage[]): Promise<PushSendResult[]> {
    if (messages.length === 0) return [];
    const messaging = firebaseMessaging();
    const channelId = process.env.FCM_ANDROID_CHANNEL_ID?.trim();
    const response = await messaging.sendEach(
      messages.map((m) => ({
        token: m.token,
        notification: m.notification,
        data: m.data,
        android: {
          priority: "high" as const,
          ...(channelId ? { notification: { channelId } } : {}),
        },
        apns: { payload: { aps: { sound: "default" } } },
      })),
    );
    return response.responses.map((r) => ({
      success: r.success,
      errorCode: r.success ? undefined : r.error?.code,
    }));
  },
});
