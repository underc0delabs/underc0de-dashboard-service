import type { Audience } from "./audience.js";
import type {
  CampaignStats,
  NewCampaign,
  NewInboxItem,
  NotificationStore,
  PushMessage,
  PushMessenger,
  PushSendResult,
  RecipientRow,
} from "./ports.js";

/** Store en memoria para tests: dedupeKey única, como el índice de Postgres. */
export const createMemoryStore = (
  users: Array<RecipientRow & { pro?: boolean; country?: string | null }>,
) => {
  const campaigns: Array<NewCampaign & { id: number; stats?: CampaignStats }> = [];
  const inbox: Array<NewInboxItem & { id: number }> = [];
  const tokens = new Map(users.map((u) => [u.userId, u.fcmToken]));
  const store: NotificationStore = {
    async createCampaign(input) {
      if (input.dedupeKey && campaigns.some((c) => c.dedupeKey === input.dedupeKey)) {
        return null;
      }
      const id = campaigns.length + 1;
      campaigns.push({ ...input, id });
      return { id };
    },
    async updateCampaign(id, stats) {
      const c = campaigns.find((x) => x.id === id);
      if (c) c.stats = stats;
    },
    async findRecipients(audience: Audience) {
      return users
        .filter((u) => {
          if (audience.kind === "pro" && !u.pro) return false;
          if (audience.kind === "free" && u.pro) return false;
          if (audience.kind === "users" && !audience.userIds?.includes(u.userId)) return false;
          if (audience.country && u.country !== audience.country) return false;
          if (audience.excludeUserIds?.includes(u.userId)) return false;
          return true;
        })
        .map((u) => ({
          userId: u.userId,
          fcmToken: tokens.get(u.userId) ?? null,
          extraTokens: u.extraTokens,
          preferences: u.preferences,
        }));
    },
    async createInboxItems(items) {
      return items.map((item) => {
        const id = inbox.length + 1;
        inbox.push({ ...item, id });
        return { id, userId: item.userId };
      });
    },
    async clearInvalidTokens(pairs) {
      let n = 0;
      for (const { userId, token } of pairs) {
        if (tokens.get(userId) === token) {
          tokens.set(userId, null);
          n += 1;
        }
      }
      return n;
    },
  };
  return { store, campaigns, inbox, tokens };
};

/**
 * Doble de firebase-admin messaging.sendEach: responde por token según `failures`
 * (token -> código de error de FCM) y registra cada lote.
 */
export const createFakeMessenger = (
  failures: Record<string, string> = {},
  available = true,
) => {
  const batches: PushMessage[][] = [];
  const messenger: PushMessenger = {
    isAvailable: () => available,
    async sendEach(messages) {
      if (messages.length > 500) throw new Error("FCM admite hasta 500 mensajes");
      batches.push(messages);
      return messages.map(
        (m): PushSendResult =>
          failures[m.token]
            ? { success: false, errorCode: failures[m.token] }
            : { success: true },
      );
    },
  };
  return { messenger, batches };
};

export const silentLogger = { info() {}, warn() {}, error() {} };
