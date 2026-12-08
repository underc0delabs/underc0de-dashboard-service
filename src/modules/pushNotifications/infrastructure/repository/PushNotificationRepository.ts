import { IPushNotificationRepository } from "../../core/repository/IPushNotificationRepository.js";
import PushNotificationModel from "../models/PushNotificationModel.js";
import configs from "../../../../configs.js";
import IPushNotification from "../../core/entities/IPushNotification.js";
import AdminUserModel from "../../../adminUsers/infrastructure/models/AdminUserModel.js";
import UserNotificationModel from "../../../notifications/infrastructure/models/UserNotificationModel.js";
import { col, fn } from "sequelize";
import {
  buildReadStatsMap,
  campaignIdsOf,
  EMPTY_READ_STATS,
  type ReadStatsRow,
} from "./campaignReadStats.js";

export const PushNotificationRepository = (): IPushNotificationRepository => ({
  async save(pushNotification) {
    const newPushNotification = await PushNotificationModel.create(pushNotification as any);
    return newPushNotification.toJSON() as IPushNotification;
  },
  async edit(pushNotification, id) {
    return await PushNotificationModel.update(pushNotification as any, { where: { id } });
  },
  async remove(id) {
    return await PushNotificationModel.destroy({ where: { id } });
  },
  async get(query) {
    const {
      page_count = configs.api.default_page_count,
      page_number = 0,
      ...rest
    } = query;

    const validFields = [
      'id',
      'title',
      'message',
      'audience',
      'status',
      'createdBy',
      'modifiedBy',
      'createdAt',
      'updatedAt',
    ];
    const whereClause: any = {};

    Object.keys(rest).forEach((key) => {
      if (
        validFields.includes(key) &&
        rest[key] !== undefined &&
        rest[key] !== null &&
        rest[key] !== ''
      ) {
        whereClause[key] = rest[key];
      }
    });

    const defaultPageCount = Number(configs.api.default_page_count) || 10;
    const pageCountNum = Number(page_count);
    const pageNumberNum = Number(page_number);

    const total = await PushNotificationModel.count({ where: whereClause });
    const pushNotifications = await PushNotificationModel.findAll({
      where: whereClause,
      limit: isNaN(pageCountNum) ? defaultPageCount : pageCountNum,
      offset: isNaN(pageNumberNum) ? 0 : pageNumberNum,
      order: [['createdAt', 'DESC']],
      include: [
        {
          model: AdminUserModel,
          as: 'creator',
          attributes: ['id', 'name', 'email'],
        },
        {
          model: AdminUserModel,
          as: 'modifier',
          attributes: ['id', 'name', 'email'],
          required: false,
        },
      ],
    });

    // Leídas por envío: una sola consulta agrupada para toda la página.
    const ids = campaignIdsOf(pushNotifications.map((n: any) => n.get({ plain: true })));
    const statsRows = ids.length
      ? ((await UserNotificationModel.findAll({
          attributes: [
            'campaignId',
            [fn('COUNT', col('id')), 'inboxCount'],
            [fn('COUNT', col('readAt')), 'readCount'],
          ],
          where: { campaignId: ids },
          group: ['campaignId'],
          raw: true,
        })) as unknown as ReadStatsRow[])
      : [];
    const statsById = buildReadStatsMap(statsRows);
    const withStats = pushNotifications.map((n: any) => {
      const plain = n.get({ plain: true });
      return { ...plain, ...(statsById.get(Number(plain.id)) ?? EMPTY_READ_STATS) };
    });

    const pagination = {
      total,
      page_number: isNaN(pageNumberNum) ? 0 : pageNumberNum,
      page_count: isNaN(pageCountNum) ? defaultPageCount : pageCountNum,
      records: pushNotifications.length,
    };
    return {
      pushNotifications: withStats as any,
      pagination,
    };
  },
  async getById(id) {
    const pushNotification = await PushNotificationModel.findByPk(id, {
      include: [
        {
          model: AdminUserModel,
          as: 'creator',
          attributes: ['id', 'name', 'email'],
        },
        {
          model: AdminUserModel,
          as: 'modifier',
          attributes: ['id', 'name', 'email'],
          required: false,
        },
      ],
    });
    return pushNotification;
  },
  async getOne(query) {
    const pushNotification = await PushNotificationModel.findOne({
      where: query,
      include: [
        {
          model: AdminUserModel,
          as: 'creator',
          attributes: ['id', 'name', 'email'],
        },
        {
          model: AdminUserModel,
          as: 'modifier',
          attributes: ['id', 'name', 'email'],
          required: false,
        },
      ],
    });
    return pushNotification;
  },
});

