import { Op, Sequelize } from "sequelize";
import User from "../../../users/infrastructure/models/UserModel.js";
import EventModel from "../../../events/infrastructure/models/EventModel.js";
import MerchantModel from "../../../merchants/infrastructure/models/MerchantModel.js";
import Raffle from "../../../raffles/infrastructure/models/RaffleModel.js";
import RaffleParticipant from "../../../raffles/infrastructure/models/RaffleParticipantModel.js";
import { toPublicProfile } from "../../../connections/core/helpers/publicProfile.js";
import { deadlineToInstant } from "../../../raffles/core/raffleDateTime.js";
import type {
  EventInfo,
  MerchantInfo,
  NotificationSources,
  RaffleInfo,
} from "../../core/triggers.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toDate = (value: unknown): Date | null => {
  const ms = deadlineToInstant(value as Date | string | null | undefined);
  return ms == null ? null : new Date(ms);
};

const toRaffleInfo = (row: any): RaffleInfo => {
  const get = (key: string) => (typeof row.get === "function" ? row.get(key) : row[key]);
  return {
    id: String(get("id")),
    title: String(get("title") ?? ""),
    status: String(get("status") ?? ""),
    participationDeadline: toDate(get("participationDeadline")) ?? new Date(NaN),
    publishedAt: toDate(get("publishedAt")),
    proOnly: Boolean(get("proOnly")),
    allowedCountry: get("allowedCountry") ?? null,
    allowedProvince: get("allowedProvince") ?? null,
    visibleInApp: get("visibleInApp") !== false,
  };
};

export const NotificationSourcesRepository = (): NotificationSources => ({
  async findRaffle(id) {
    if (!UUID_RE.test(id)) return null;
    const row = await Raffle.findOne({ where: { id, deletedAt: null } });
    return row ? toRaffleInfo(row) : null;
  },

  async listPublishedRafflesClosingBetween(now, until) {
    const rows = await Raffle.findAll({
      where: {
        deletedAt: null,
        visibleInApp: true,
        status: "published",
        participationDeadline: { [Op.gt]: now, [Op.lte]: until },
      },
      order: [["participationDeadline", "ASC"]],
    });
    return rows.map(toRaffleInfo);
  },

  async listRaffleParticipantIds(raffleId) {
    const rows = (await RaffleParticipant.findAll({
      where: { raffleId },
      attributes: ["userId"],
      raw: true,
    })) as any[];
    return Array.from(new Set(rows.map((r) => Number(r.userId))));
  },

  async findMerchant(id) {
    const row: any = await MerchantModel.findByPk(id);
    if (!row) return null;
    const plain = row.toJSON();
    return {
      id: plain.id,
      name: String(plain.name ?? ""),
      status: plain.status !== false,
      usersDisccount: plain.usersDisccount ?? null,
      usersProDisccount: plain.usersProDisccount ?? null,
    } as MerchantInfo;
  },

  async listVisibleEventsStartingOn(date) {
    const rows = (await EventModel.findAll({
      where: { visibleInApp: true, startDate: date },
    })) as any[];
    return rows.map((row): EventInfo => {
      const plain = row.toJSON();
      return {
        id: String(plain.id),
        title: plain.title ?? null,
        startDate: String(plain.startDate).slice(0, 10),
        startTime: plain.startTime ?? null,
        place: plain.place ?? null,
        modality: plain.modality ?? null,
      };
    });
  },

  async findAppUserIdByForumIdentity({ email, username }) {
    const byLower = async (column: "email" | "username", value?: string | null) => {
      const v = value?.trim().toLowerCase();
      if (!v) return null;
      const row: any = await User.findOne({
        where: {
          [Op.and]: [
            { status: true },
            Sequelize.where(Sequelize.fn("lower", Sequelize.col(column)), v),
          ],
        },
        attributes: ["id"],
        raw: true,
      });
      return row ? Number(row.id) : null;
    };
    return (await byLower("email", email)) ?? (await byLower("username", username));
  },

  async findActiveUserDisplayName(userId) {
    if (!Number.isSafeInteger(userId) || userId <= 0 || userId > 2147483647) return null;
    const row: any = await User.findOne({
      where: { id: userId, status: true },
      attributes: ["id", "username", "name", "lastname"],
      raw: true,
    });
    if (!row) return null;
    const profile = toPublicProfile(row);
    return profile.displayName || profile.username || null;
  },
});
