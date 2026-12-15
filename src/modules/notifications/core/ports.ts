import type { Audience } from "./audience.js";
import type {
  NotificationPreferences,
  NotificationType,
} from "./notificationTypes.js";

export type CampaignSource = "manual" | "auto";

export type CampaignStatus =
  | "sending"
  | "sent"
  | "partial"
  | "failed"
  | "inbox_only"
  | "no_recipients";

export type NewCampaign = {
  title: string;
  body: string;
  type: NotificationType;
  targetId: string | null;
  audience: Audience;
  source: CampaignSource;
  createdBy: number | null;
  dedupeKey: string | null;
};

export type CampaignStats = {
  status: CampaignStatus;
  recipientCount: number;
  pushSentCount: number;
  pushFailedCount: number;
  invalidTokensRemoved: number;
};

export type RecipientRow = {
  userId: number;
  /** Último token registrado (Users.fcmToken). */
  fcmToken: string | null;
  /** Tokens de todos los dispositivos (UserPushTokens); puede repetir fcmToken. */
  extraTokens?: string[];
  preferences: Partial<NotificationPreferences> | null;
};

export type NewInboxItem = {
  userId: number;
  campaignId: number | null;
  type: NotificationType;
  title: string;
  body: string;
  data: Record<string, unknown>;
};

export type InboxItem = {
  id: number;
  userId: number;
  type: NotificationType;
  title: string;
  body: string;
  data: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
};

/** Persistencia de campañas, bandeja, destinatarios y tokens. */
export interface NotificationStore {
  /** Devuelve null si dedupeKey ya existe (el envío ya se hizo o está en curso). */
  createCampaign(input: NewCampaign): Promise<{ id: number } | null>;
  updateCampaign(id: number, stats: CampaignStats): Promise<void>;
  /** Usuarios activos de la audiencia, con su token y preferencias guardadas. */
  findRecipients(audience: Audience): Promise<RecipientRow[]>;
  /** Crea los ítems de bandeja y devuelve sus ids (en cualquier orden). */
  createInboxItems(items: NewInboxItem[]): Promise<Array<{ id: number; userId: number }>>;
  /** Borra los tokens que FCM dio por muertos (todos los dispositivos y Users.fcmToken). */
  clearInvalidTokens(pairs: Array<{ userId: number; token: string }>): Promise<number>;
}

/** Mensaje FCM: todos los valores de data son string. */
export type PushMessage = {
  token: string;
  notification: { title: string; body: string };
  data: Record<string, string>;
};

export type PushSendResult = { success: boolean; errorCode?: string };

/** Envío a FCM. Implementado con firebase-admin (messaging.sendEach). */
export interface PushMessenger {
  isAvailable(): boolean;
  /** Hasta 500 mensajes por llamada; devuelve un resultado por mensaje, en orden. */
  sendEach(messages: PushMessage[]): Promise<PushSendResult[]>;
}

export type CampaignView = {
  id: number;
  title: string;
  body: string;
  type: NotificationType;
  targetId: string | null;
  audience: string;
  audienceUserIds: number[] | null;
  source: CampaignSource;
  status: string;
  recipientCount: number;
  pushSentCount: number;
  pushFailedCount: number;
  invalidTokensRemoved: number;
  createdAt: string;
  createdBy: { id: number; name: string | null } | null;
};

/** Bandeja y preferencias del usuario de la app; historial para el panel. */
export interface InboxStore {
  listForUser(
    userId: number,
    offset: number,
    limit: number,
  ): Promise<{ items: InboxItem[]; total: number; unread: number }>;
  /** null si no existe o no es del usuario. Si ya estaba leída, conserva readAt. */
  markRead(userId: number, id: number): Promise<InboxItem | null>;
  markAllRead(userId: number): Promise<number>;
  countUnread(userId: number): Promise<number>;
  getPreferences(userId: number): Promise<Partial<NotificationPreferences> | null>;
  savePreferences(userId: number, prefs: NotificationPreferences): Promise<void>;
  listCampaigns(offset: number, limit: number): Promise<{ items: CampaignView[]; total: number }>;
}
