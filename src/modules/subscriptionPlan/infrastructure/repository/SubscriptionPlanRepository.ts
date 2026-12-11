import { ISubscriptionPlanRepository } from "../../core/repository/ISubscriptionPlanRepository.js";
import SubscriptionPlanModel from "../models/SubscriptionPlanModel.js";
import { Op } from "sequelize";
import configs from "../../../../configs.js";
import ISubscriptionPlan from "../../core/entities/ISubscriptionPlan.js";
import { notifyWalletPassMaybeChanged } from "../../../../services/wallet/walletPassChangeHook.js";

/** FREE/PRO depende de los planes: avisar a Wallet cuando cambian. */
const notifyWalletForPlan = async (id: unknown) => {
  try {
    const plan = await SubscriptionPlanModel.findByPk(id as any, { attributes: ["userId"] });
    notifyWalletPassMaybeChanged((plan?.toJSON() as any)?.userId);
  } catch {
    // El aviso a Wallet nunca debe romper la operación principal.
  }
};

export const SubscriptionPlanRepository = (): ISubscriptionPlanRepository => ({
  async save(subscriptionPlan) {
    const { id, ...data } = subscriptionPlan as any;
    const newSubscriptionPlan = await SubscriptionPlanModel.create(data);
    notifyWalletPassMaybeChanged((newSubscriptionPlan.toJSON() as any).userId);
    return newSubscriptionPlan.toJSON() as ISubscriptionPlan;
  },
  async edit(subscriptionPlan, id) {
    const result = await SubscriptionPlanModel.update(subscriptionPlan as any, { where: { id } });
    void notifyWalletForPlan(id);
    return result;
  },
  async remove(id) {
    await notifyWalletForPlan(id);
    return await SubscriptionPlanModel.destroy({ where: { id } });
  },
  async get(query) {
    const {
      page_count = configs.api.default_page_count,
      page_number = 0,
      ...rest
    } = query;
    const total = await SubscriptionPlanModel.count(rest);
    const subscriptionPlans = await SubscriptionPlanModel.findAll({
      where: rest,
      limit: Number(page_count),
      offset: Number(page_number),
      order: [['createdAt', 'DESC']]
    });
    const pagination = {
      total,
      page_number,
      page_count,
      records: subscriptionPlans.length,
    };
    return {
      subscriptionPlans,
      pagination,
    };
  },
  async getById(id) {
    return await SubscriptionPlanModel.findByPk(id);
  },
  async getOne(query) {
    return await SubscriptionPlanModel.findOne({ where: query });
  },
  async listAppleActiveExpiredBefore(cutoff, limit) {
    const rows = await SubscriptionPlanModel.findAll({
      where: {
        provider: "apple",
        status: "ACTIVE",
        expirationDate: { [Op.lt]: cutoff },
      },
      order: [["id", "ASC"]],
      limit,
    });
    return rows.map((r) => r.toJSON());
  },
  async markAppleExpired(id, cutoff) {
    const [affected] = await SubscriptionPlanModel.update(
      { status: "EXPIRED" } as any,
      {
        where: {
          id,
          provider: "apple",
          status: "ACTIVE",
          expirationDate: { [Op.lt]: cutoff },
        },
      },
    );
    if (affected > 0) void notifyWalletForPlan(id);
    return affected;
  },
});

