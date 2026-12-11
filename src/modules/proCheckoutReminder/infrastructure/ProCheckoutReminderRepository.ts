import { Op, QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import UserNotificationPreference from "../../notifications/infrastructure/models/UserNotificationPreferenceModel.js";
import type { IUserRepository } from "../../users/core/repository/IMongoUserRepository.js";
import type { PendingCheckoutRow, ReminderUserInfo } from "../core/candidates.js";
import type { ProCheckoutReminderStore } from "../core/RunProCheckoutReminderAction.js";

/** Límite de usuarios que se evalúan por corrida (cada uno es una lectura con sus planes). */
const MAX_USERS_EVALUATED = 2000;

const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT }) as unknown as Promise<T[]>;

/** SQL compatible con PostgreSQL 9.2 (sin ON CONFLICT ni FILTER). */
export const ProCheckoutReminderRepository = (
  userRepository: IUserRepository
): ProCheckoutReminderStore => ({
  async listPendingCheckouts(since) {
    const rows = await select<any>(
      `SELECT sp.id AS "planId", sp."userId" AS "userId", sp."createdAt" AS "createdAt",
              sp."planKind" AS "planKind"
         FROM "SubscriptionPlans" sp
        WHERE sp.status = 'PENDING'
          AND sp."userId" IS NOT NULL
          AND COALESCE(sp.provider::text, 'mercadopago') = 'mercadopago'
          AND sp."mpPreapprovalId" !~ '^(admin-|owner-|apple-)'
          AND sp."createdAt" >= :since
        ORDER BY sp."createdAt" ASC
        LIMIT 5000`,
      { since }
    );
    return rows.map(
      (r): PendingCheckoutRow => ({
        planId: Number(r.planId),
        userId: Number(r.userId),
        createdAt: new Date(r.createdAt),
        planKind: r.planKind ?? null,
      })
    );
  },

  async lastReminderAt(userIds) {
    const out = new Map<number, Date>();
    if (!userIds.length) return out;
    const rows = await select<any>(
      `SELECT "userId", MAX("sentAt") AS "sentAt"
         FROM "ProCheckoutReminders"
        WHERE "userId" IN (:userIds)
        GROUP BY "userId"`,
      { userIds }
    );
    for (const r of rows) out.set(Number(r.userId), new Date(r.sentAt));
    return out;
  },

  async loadUsers(userIds) {
    const out = new Map<number, ReminderUserInfo>();
    const ids = userIds.slice(0, MAX_USERS_EVALUATED);
    if (userIds.length > ids.length) {
      console.warn("[PRO REMINDER] demasiados usuarios con checkout pendiente; se evalúan los primeros", {
        total: userIds.length,
        evaluados: ids.length,
      });
    }
    if (!ids.length) return out;
    const prefRows = (await UserNotificationPreference.findAll({
      where: { userId: { [Op.in]: ids } },
      raw: true,
    })) as any[];
    const prefs = new Map(prefRows.map((r) => [Number(r.userId), r]));
    for (const id of ids) {
      // getById arma `vip` con la regla central (resolveUserVip + Empresa Amiga).
      const user = await userRepository.getById(String(id));
      if (!user) continue;
      out.set(id, {
        active: user.status === true || user.status === 1 || user.status === "true",
        vip: Boolean(user.vip),
        hasPushToken: typeof user.fcmToken === "string" && user.fcmToken.trim() !== "",
        preferences: prefs.get(id) ?? null,
      });
    }
    return out;
  },

  async claim(userId, planId, now, cooldownSince) {
    try {
      const rows = await select<any>(
        `INSERT INTO "ProCheckoutReminders"
           ("userId", "subscriptionPlanId", "sentAt", outcome, "createdAt", "updatedAt")
         SELECT :userId, :planId, :now, 'claimed', :now, :now
          WHERE NOT EXISTS (
            SELECT 1 FROM "ProCheckoutReminders"
             WHERE "userId" = :userId AND "sentAt" >= :cooldownSince
          )
         RETURNING id`,
        { userId, planId, now, cooldownSince }
      );
      return rows[0]?.id != null ? Number(rows[0].id) : null;
    } catch (error: any) {
      // UNIQUE(subscriptionPlanId): otro proceso ya reservó este checkout.
      if (error?.name === "SequelizeUniqueConstraintError" || error?.original?.code === "23505") {
        return null;
      }
      throw error;
    }
  },

  async finish(reminderId, outcome, campaignId) {
    await sequelize.query(
      `UPDATE "ProCheckoutReminders"
          SET outcome = :outcome, "campaignId" = :campaignId, "updatedAt" = NOW()
        WHERE id = :reminderId`,
      { replacements: { reminderId, outcome, campaignId } }
    );
  },

  /** Convirtió = tiene un pago de una suscripción de MP que no es Empresa Amiga después del aviso. */
  async conversion(days) {
    const [row] = await select<any>(
      `SELECT COUNT(*) AS reminded,
              SUM(CASE WHEN EXISTS (
                    SELECT 1 FROM "Payments" p
                      JOIN "SubscriptionPlans" sp ON sp.id = p."userSubscriptionId"
                     WHERE sp."userId" = r."userId"
                       AND p."paidAt" >= r."sentAt"
                       AND COALESCE(sp."planKind", 'pro') <> 'empresa_amiga'
                  ) THEN 1 ELSE 0 END) AS converted
         FROM "ProCheckoutReminders" r
        WHERE r.outcome IN ('sent', 'inbox_only')
          AND r."sentAt" >= NOW() - (:days * INTERVAL '1 day')`,
      { days }
    );
    return { reminded: Number(row?.reminded ?? 0), converted: Number(row?.converted ?? 0) };
  },
});
