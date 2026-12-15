import { Op, UniqueConstraintError } from "sequelize";
import AdminUserModel from "../../../adminUsers/infrastructure/models/AdminUserModel.js";
import PushNotificationModel from "../../../pushNotifications/infrastructure/models/PushNotificationModel.js";
import User from "../../../users/infrastructure/models/UserModel.js";
import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { audienceLabel, type Audience } from "../../core/audience.js";
import {
  PREFERENCE_KEYS,
  type NotificationPreferences,
  type NotificationType,
} from "../../core/notificationTypes.js";
import type {
  CampaignView,
  InboxItem,
  InboxStore,
  NotificationStore,
  RecipientRow,
} from "../../core/ports.js";
import UserNotification from "../models/UserNotificationModel.js";
import UserNotificationPreference from "../models/UserNotificationPreferenceModel.js";
import type { PushTokenStore } from "../../core/pushTokens.js";
import { PushTokenRepository } from "./PushTokenRepository.js";

const ID_CHUNK = 5000;

const toIso = (value: unknown): string | null => {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const toInboxItem = (row: any): InboxItem => {
  const plain = typeof row?.toJSON === "function" ? row.toJSON() : row;
  return {
    id: Number(plain.id),
    userId: Number(plain.userId),
    type: plain.type as NotificationType,
    title: plain.title,
    body: plain.body,
    data: plain.data && typeof plain.data === "object" ? plain.data : {},
    readAt: toIso(plain.readAt),
    createdAt: toIso(plain.createdAt) ?? new Date().toISOString(),
  };
};

const toCampaignView = (row: any): CampaignView => {
  const plain = typeof row?.toJSON === "function" ? row.toJSON() : row;
  return {
    id: Number(plain.id),
    title: plain.title,
    body: plain.message,
    type: (plain.type ?? "generic") as NotificationType,
    targetId: plain.targetId ?? null,
    audience: plain.audience,
    audienceUserIds: Array.isArray(plain.audienceUserIds) ? plain.audienceUserIds : null,
    source: plain.source ?? "manual",
    status: plain.status,
    recipientCount: Number(plain.recipientCount ?? 0),
    pushSentCount: Number(plain.pushSentCount ?? 0),
    pushFailedCount: Number(plain.pushFailedCount ?? 0),
    invalidTokensRemoved: Number(plain.invalidTokensRemoved ?? 0),
    createdAt: toIso(plain.createdAt) ?? "",
    createdBy: plain.creator
      ? { id: Number(plain.creator.id), name: plain.creator.name ?? null }
      : null,
  };
};

const chunk = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/**
 * Ids de usuarios PRO con la misma regla que el panel (resolveUserVip sobre
 * listSubscriptionCandidates). Si el repo no la expone, cae a is_pro.
 */
const loadProUserIds = async (userRepository: IUserRepository): Promise<number[]> => {
  if (typeof userRepository.listSubscriptionCandidates === "function") {
    const candidates = await userRepository.listSubscriptionCandidates({ status: true });
    return candidates.filter((u: any) => u?.vip).map((u: any) => Number(u.id));
  }
  const rows = await User.findAll({
    where: { status: true, is_pro: true },
    attributes: ["id"],
    raw: true,
  });
  return rows.map((r: any) => Number(r.id));
};

export const NotificationRepository = (
  userRepository: IUserRepository,
  pushTokens: PushTokenStore = PushTokenRepository(),
): NotificationStore & InboxStore => ({
  async createCampaign(input) {
    try {
      const row = await PushNotificationModel.create({
        title: input.title,
        message: input.body,
        type: input.type,
        targetId: input.targetId,
        audience: audienceLabel(input.audience),
        audienceUserIds:
          input.audience.kind === "users" ? input.audience.userIds ?? [] : null,
        source: input.source,
        status: "sending",
        createdBy: input.createdBy,
        dedupeKey: input.dedupeKey,
      } as any);
      return { id: Number((row as any).get("id")) };
    } catch (error) {
      if (error instanceof UniqueConstraintError && input.dedupeKey) {
        return null;
      }
      throw error;
    }
  },

  async updateCampaign(id, stats) {
    await PushNotificationModel.update({ ...stats } as any, { where: { id } });
  },

  async findRecipients(audience: Audience): Promise<RecipientRow[]> {
    const conditions: any[] = [{ status: true }];
    if (audience.kind === "users") {
      if (!audience.userIds?.length) return [];
      conditions.push({ id: { [Op.in]: audience.userIds } });
    }
    if (audience.country) conditions.push({ country: audience.country });
    if (audience.province) conditions.push({ province: audience.province });
    if (audience.excludeUserIds?.length) {
      conditions.push({ id: { [Op.notIn]: audience.excludeUserIds } });
    }
    if (audience.kind === "pro" || audience.kind === "free") {
      const proIds = await loadProUserIds(userRepository);
      if (audience.kind === "pro") {
        if (proIds.length === 0) return [];
        conditions.push({ id: { [Op.in]: proIds } });
      } else if (proIds.length > 0) {
        conditions.push({ id: { [Op.notIn]: proIds } });
      }
    }

    const users = (await User.findAll({
      where: { [Op.and]: conditions },
      attributes: ["id", "fcmToken"],
      raw: true,
    })) as unknown as Array<{ id: number; fcmToken: string | null }>;
    if (users.length === 0) return [];

    const prefsByUser = new Map<number, Partial<NotificationPreferences>>();
    for (const ids of chunk(users.map((u) => Number(u.id)), ID_CHUNK)) {
      const rows = (await UserNotificationPreference.findAll({
        where: { userId: { [Op.in]: ids } },
        raw: true,
      })) as any[];
      for (const row of rows) prefsByUser.set(Number(row.userId), row);
    }

    // Todos los dispositivos de cada usuario. Si la tabla falla, al menos el último token.
    let tokensByUser = new Map<number, string[]>();
    try {
      tokensByUser = await pushTokens.tokensByUser(users.map((u) => Number(u.id)));
    } catch (error) {
      console.error(
        "[NOTIFICATIONS] No se pudieron leer los dispositivos (UserPushTokens):",
        error instanceof Error ? error.message : error,
      );
    }

    return users.map((u) => ({
      userId: Number(u.id),
      fcmToken: u.fcmToken ?? null,
      extraTokens: tokensByUser.get(Number(u.id)) ?? [],
      preferences: prefsByUser.get(Number(u.id)) ?? null,
    }));
  },

  async createInboxItems(items) {
    if (items.length === 0) return [];
    const rows = await UserNotification.bulkCreate(items as any[], { returning: true });
    return rows.map((r: any) => ({
      id: Number(r.get("id")),
      userId: Number(r.get("userId")),
    }));
  },

  async clearInvalidTokens(pairs) {
    // SQL directo: con omitNull, User.update({ fcmToken: null }) no borraba nada.
    return pushTokens.removeInvalid(pairs.map((p) => p.token));
  },

  async listForUser(userId, offset, limit) {
    const { rows, count } = await UserNotification.findAndCountAll({
      where: { userId },
      order: [
        ["createdAt", "DESC"],
        ["id", "DESC"],
      ],
      offset,
      limit,
    });
    const unread = await UserNotification.count({ where: { userId, readAt: null } });
    return { items: rows.map(toInboxItem), total: count, unread };
  },

  async markRead(userId, id) {
    const row: any = await UserNotification.findOne({ where: { id, userId } });
    if (!row) return null;
    if (!row.get("readAt")) {
      await row.update({ readAt: new Date() });
    }
    return toInboxItem(row);
  },

  async markAllRead(userId) {
    const [count] = await UserNotification.update(
      { readAt: new Date() } as any,
      { where: { userId, readAt: null } },
    );
    return count;
  },

  async countUnread(userId) {
    return UserNotification.count({ where: { userId, readAt: null } });
  },

  async getPreferences(userId) {
    const row: any = await UserNotificationPreference.findByPk(userId, { raw: true });
    if (!row) return null;
    const prefs: Partial<NotificationPreferences> = {};
    for (const key of PREFERENCE_KEYS) prefs[key] = Boolean(row[key]);
    return prefs;
  },

  async savePreferences(userId, prefs) {
    // Sin Model.upsert: en Postgres genera ON CONFLICT, que no existe en 9.2 (prod).
    const updated = await UserNotificationPreference.update(prefs as any, { where: { userId } });
    if (updated[0] > 0) return;
    try {
      await UserNotificationPreference.create({ userId, ...prefs } as any);
    } catch (error: any) {
      if (error?.name !== "SequelizeUniqueConstraintError") throw error;
      // Otro request lo creó en el medio: se aplica el cambio sobre esa fila.
      await UserNotificationPreference.update(prefs as any, { where: { userId } });
    }
  },

  async listCampaigns(offset, limit) {
    const { rows, count } = await PushNotificationModel.findAndCountAll({
      order: [
        ["createdAt", "DESC"],
        ["id", "DESC"],
      ],
      offset,
      limit,
      include: [
        {
          model: AdminUserModel,
          as: "creator",
          attributes: ["id", "name"],
          required: false,
        },
      ],
    });
    return { items: rows.map(toCampaignView), total: count };
  },
});
