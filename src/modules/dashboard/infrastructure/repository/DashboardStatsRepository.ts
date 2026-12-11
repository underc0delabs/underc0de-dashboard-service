import { QueryTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";

/**
 * Consultas agregadas (solo lectura) para el dashboard del panel.
 * Ojo: Postgres 9.2 → nada de FILTER, LATERAL ni jsonb; usar SUM(CASE ...).
 */
export const TZ = "America/Argentina/Buenos_Aires";

const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}) =>
  sequelize.query(sql, {
    type: QueryTypes.SELECT,
    replacements: { tz: TZ, ...replacements },
  }) as Promise<T[]>;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const MONTH_START_SQL = `date_trunc('month', now() AT TIME ZONE :tz)`;

export interface IDashboardStatsRepository {
  usersSummary(): Promise<Record<string, number>>;
  signupsByMonth(months: number): Promise<Array<{ month: string; count: number }>>;
  usersByCountry(limit: number): Promise<Array<{ country: string; count: number }>>;
  revenueByMonth(months: number): Promise<
    Array<{ month: string; amount: number; payments: number; payers: number }>
  >;
  payerMonths(): Promise<Array<{ userId: number; month: string }>>;
  revenueTotals(): Promise<Record<string, number | string | null>>;
  latestPayments(limit: number): Promise<any[]>;
  birthdaysOn(monthDays: string[]): Promise<any[]>;
  merchants(): Promise<{ total: number; active: number; byCategory: any[] }>;
  notifications(): Promise<{ total: number; sent: number; last30d: number; byAudience: any[]; last: any | null }>;
  raffles(): Promise<{ byStatus: Record<string, number>; participants: number; open: any[] }>;
  events(): Promise<{ total: number; upcomingCount: number; upcoming: any[] }>;
  bingo(): Promise<{ total: number; active: any | null }>;
  adminUsers(): Promise<{ total: number; active: number }>;
  mercadoPago(): Promise<Record<string, unknown>>;
  activeMpSubscriptions(): Promise<
    Array<{
      planId: number;
      userId: number | null;
      lastAmount: number;
      lastPaidAt: string | null;
      planKind: string | null;
      mpAmount: number | null;
      paidThisMonth: boolean;
      dueThisMonth: boolean;
    }>
  >;
}

export const DashboardStatsRepository = (): IDashboardStatsRepository => ({
  async usersSummary() {
    const [row] = await select(`
      SELECT COUNT(*) AS total,
        SUM(CASE WHEN status THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN "createdAt" AT TIME ZONE :tz >= ${MONTH_START_SQL} THEN 1 ELSE 0 END) AS "newThisMonth",
        SUM(CASE WHEN "createdAt" AT TIME ZONE :tz >= ${MONTH_START_SQL} - interval '1 month'
                  AND "createdAt" AT TIME ZONE :tz < ${MONTH_START_SQL} THEN 1 ELSE 0 END) AS "newLastMonth",
        SUM(CASE WHEN "createdAt" >= now() - interval '7 days' THEN 1 ELSE 0 END) AS "new7d",
        SUM(CASE WHEN "createdAt" >= now() - interval '30 days' THEN 1 ELSE 0 END) AS "new30d",
        SUM(CASE WHEN "fcmToken" IS NOT NULL AND "fcmToken" <> '' THEN 1 ELSE 0 END) AS "withPush",
        SUM(CASE WHEN birthday IS NOT NULL THEN 1 ELSE 0 END) AS "withBirthday"
      FROM "Users"`);
    const out: Record<string, number> = {};
    Object.keys(row ?? {}).forEach((k) => (out[k] = num((row as any)[k])));
    return out;
  },

  async signupsByMonth(months) {
    const rows = await select(
      `SELECT to_char(date_trunc('month', "createdAt" AT TIME ZONE :tz), 'YYYY-MM') AS month, COUNT(*) AS count
       FROM "Users"
       WHERE "createdAt" AT TIME ZONE :tz >= ${MONTH_START_SQL} - (:back || ' months')::interval
       GROUP BY 1 ORDER BY 1`,
      { back: String(months - 1) }
    );
    return rows.map((r: any) => ({ month: r.month, count: num(r.count) }));
  },

  async usersByCountry(limit) {
    const rows = await select(
      `SELECT COALESCE(NULLIF(TRIM(country), ''), 'Sin dato') AS country, COUNT(*) AS count
       FROM "Users" GROUP BY 1 ORDER BY 2 DESC LIMIT :limit`,
      { limit }
    );
    return rows.map((r: any) => ({ country: r.country, count: num(r.count) }));
  },

  async revenueByMonth(months) {
    const rows = await select(
      `SELECT to_char(date_trunc('month', pay."paidAt" AT TIME ZONE :tz), 'YYYY-MM') AS month,
              SUM(pay.amount) AS amount, COUNT(*) AS payments, COUNT(DISTINCT sp."userId") AS payers
       FROM "Payments" pay
       LEFT JOIN "SubscriptionPlans" sp ON sp.id = pay."userSubscriptionId"
       WHERE pay.status = 'approved'
         AND pay."paidAt" AT TIME ZONE :tz >= ${MONTH_START_SQL} - (:back || ' months')::interval
       GROUP BY 1 ORDER BY 1`,
      { back: String(months - 1) }
    );
    return rows.map((r: any) => ({
      month: r.month,
      amount: num(r.amount),
      payments: num(r.payments),
      payers: num(r.payers),
    }));
  },

  async payerMonths() {
    // Todos los pares (usuario, mes con pago): hace falta el historial para saber quién es alta nueva.
    const rows = await select(
      `SELECT sp."userId" AS "userId",
              to_char(date_trunc('month', pay."paidAt" AT TIME ZONE :tz), 'YYYY-MM') AS month
       FROM "Payments" pay
       JOIN "SubscriptionPlans" sp ON sp.id = pay."userSubscriptionId"
       WHERE pay.status = 'approved' AND sp."userId" IS NOT NULL
       GROUP BY 1, 2`
    );
    return rows.map((r: any) => ({ userId: num(r.userId), month: r.month }));
  },

  async revenueTotals() {
    const [row] = await select(`
      SELECT COALESCE(SUM(amount), 0) AS total, COUNT(*) AS payments,
        COALESCE(SUM(CASE WHEN "paidAt" AT TIME ZONE :tz >= ${MONTH_START_SQL} THEN amount ELSE 0 END), 0) AS "thisMonth",
        COALESCE(SUM(CASE WHEN "paidAt" AT TIME ZONE :tz >= ${MONTH_START_SQL} - interval '1 month'
                       AND "paidAt" AT TIME ZONE :tz < ${MONTH_START_SQL} THEN amount ELSE 0 END), 0) AS "lastMonth",
        COALESCE(SUM(CASE WHEN "paidAt" >= now() - interval '30 days' THEN amount ELSE 0 END), 0) AS "last30d",
        MAX("paidAt") AS "lastPaidAt", MAX("createdAt") AS "lastRecordedAt",
        MAX(currency) AS currency
      FROM "Payments" WHERE status = 'approved'`);
    return {
      total: num(row?.total),
      payments: num(row?.payments),
      thisMonth: num(row?.thisMonth),
      lastMonth: num(row?.lastMonth),
      last30d: num(row?.last30d),
      lastPaidAt: row?.lastPaidAt ?? null,
      lastRecordedAt: row?.lastRecordedAt ?? null,
      currency: row?.currency ?? "ARS",
    };
  },

  async latestPayments(limit) {
    const rows = await select(
      `SELECT pay.id, pay.amount, pay.currency, pay."paidAt", pay.status,
              u.id AS "userId", u.username, u.name, u.lastname, sp.provider
       FROM "Payments" pay
       LEFT JOIN "SubscriptionPlans" sp ON sp.id = pay."userSubscriptionId"
       LEFT JOIN "Users" u ON u.id = sp."userId"
       ORDER BY pay."paidAt" DESC NULLS LAST, pay.id DESC
       LIMIT :limit`,
      { limit }
    );
    return rows.map((r: any) => ({ ...r, amount: num(r.amount) }));
  },

  async birthdaysOn(monthDays) {
    if (!monthDays.length) return [];
    // Igual que listUsersWithBirthdays: la fecha se toma en UTC (YYYY-MM-DD guardado a medianoche UTC).
    return select(
      `SELECT id, username, name, lastname, phone,
              to_char(birthday AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS birthday,
              to_char(birthday AT TIME ZONE 'UTC', 'MM-DD') AS "monthDay"
       FROM "Users"
       WHERE status = true AND birthday IS NOT NULL
         AND to_char(birthday AT TIME ZONE 'UTC', 'MM-DD') IN (:monthDays)
       ORDER BY 7, name`,
      { monthDays }
    );
  },

  async merchants() {
    const [row] = await select(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN status THEN 1 ELSE 0 END) AS active FROM "Merchants"`
    );
    const byCategory = await select(
      `SELECT COALESCE(c.name, 'Sin categoría') AS name, COUNT(*) AS count
       FROM "Merchants" m LEFT JOIN "Categories" c ON c.id = m.category
       GROUP BY 1 ORDER BY 2 DESC`
    );
    return {
      total: num(row?.total),
      active: num(row?.active),
      byCategory: byCategory.map((r: any) => ({ name: r.name, count: num(r.count) })),
    };
  },

  async notifications() {
    const [row] = await select(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN "createdAt" >= now() - interval '30 days' THEN 1 ELSE 0 END) AS "last30d"
       FROM "PushNotifications"`
    );
    const byAudience = await select(
      `SELECT audience, COUNT(*) AS count FROM "PushNotifications" GROUP BY 1 ORDER BY 2 DESC`
    );
    const [last] = await select(
      `SELECT id, title, audience, status, "createdAt" FROM "PushNotifications" ORDER BY "createdAt" DESC LIMIT 1`
    );
    return {
      total: num(row?.total),
      sent: num(row?.sent),
      last30d: num(row?.last30d),
      byAudience: byAudience.map((r: any) => ({ audience: r.audience, count: num(r.count) })),
      last: last ?? null,
    };
  },

  async raffles() {
    const statusRows = await select(
      `SELECT status, COUNT(*) AS count FROM "Raffles" WHERE "deletedAt" IS NULL GROUP BY 1`
    );
    const byStatus: Record<string, number> = {};
    statusRows.forEach((r: any) => (byStatus[r.status] = num(r.count)));
    const [p] = await select(
      `SELECT COUNT(*) AS total FROM "RaffleParticipants" rp
       JOIN "Raffles" r ON r.id = rp."raffleId" WHERE r."deletedAt" IS NULL`
    );
    const open = await select(
      `SELECT r.id, r.title, r.status, r."participationDeadline", r."claimDeadline", r."proOnly", r."visibleInApp",
              (SELECT COUNT(*) FROM "RaffleParticipants" rp WHERE rp."raffleId" = r.id) AS participants
       FROM "Raffles" r
       WHERE r."deletedAt" IS NULL AND r.status IN ('published', 'closed', 'drawn')
       ORDER BY r."participationDeadline" ASC LIMIT 8`
    );
    return {
      byStatus,
      participants: num(p?.total),
      open: open.map((r: any) => ({ ...r, participants: num(r.participants) })),
    };
  },

  async events() {
    const [row] = await select(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN COALESCE("endDate", "startDate") >= (now() AT TIME ZONE :tz)::date THEN 1 ELSE 0 END) AS upcoming
       FROM "Events" WHERE "deletedAt" IS NULL`
    );
    const upcoming = await select(
      `SELECT id, title, "eventType", "startDate", "endDate", "startTime", place, modality, "visibleInApp"
       FROM "Events"
       WHERE "deletedAt" IS NULL AND COALESCE("endDate", "startDate") >= (now() AT TIME ZONE :tz)::date
       ORDER BY "startDate" ASC NULLS LAST LIMIT 5`
    );
    return { total: num(row?.total), upcomingCount: num(row?.upcoming), upcoming };
  },

  async bingo() {
    const [row] = await select(`SELECT COUNT(*) AS total FROM "BingoEvents"`);
    const [active] = await select(
      `SELECT e.id, e.name, e.status, e."startDate", e."endDate",
              (SELECT COUNT(*) FROM "BingoBoardEntries" b WHERE b."bingoEventId" = e.id) AS participants,
              (SELECT COUNT(*) FROM "BingoBoardEntries" b WHERE b."bingoEventId" = e.id AND b."completedAt" IS NOT NULL) AS completed
       FROM "BingoEvents" e WHERE e.status = 'active' ORDER BY e."updatedAt" DESC LIMIT 1`
    );
    return {
      total: num(row?.total),
      active: active
        ? { ...active, participants: num(active.participants), completed: num(active.completed) }
        : null,
    };
  },

  async adminUsers() {
    const [row] = await select(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN status THEN 1 ELSE 0 END) AS active FROM "AdminUsers"`
    );
    return { total: num(row?.total), active: num(row?.active) };
  },

  /**
   * Suscripciones de Mercado Pago activas (no internas ni Apple), con el monto y la fecha
   * del último pago. Incluye las que no están vinculadas a ningún usuario (userId null).
   */
  async activeMpSubscriptions() {
    const rows = await select(`
      SELECT sp.id AS "planId", sp."userId" AS "userId", lp.amount AS "lastAmount", lp."paidAt" AS "lastPaidAt",
        sp."planKind" AS "planKind", sp."mpAmount" AS "mpAmount",
        CASE WHEN lp."paidAt" AT TIME ZONE :tz >= ${MONTH_START_SQL} THEN 1 ELSE 0 END AS "paidThisMonth",
        CASE WHEN sp."nextPaymentDate" IS NULL
               OR sp."nextPaymentDate" AT TIME ZONE :tz < ${MONTH_START_SQL} + interval '1 month'
             THEN 1 ELSE 0 END AS "dueThisMonth"
      FROM "SubscriptionPlans" sp
      LEFT JOIN (
        SELECT DISTINCT ON (p."userSubscriptionId") p."userSubscriptionId", p.amount, p."paidAt"
        FROM "Payments" p
        ORDER BY p."userSubscriptionId", p."paidAt" DESC
      ) lp ON lp."userSubscriptionId" = sp.id
      WHERE sp.status = 'ACTIVE'
        AND sp.provider = 'mercadopago'
        AND sp."mpPreapprovalId" !~ '^(admin-|owner-|apple-)'`);
    return rows.map((r: any) => ({
      planId: num(r.planId),
      userId: r.userId == null ? null : num(r.userId),
      lastAmount: num(r.lastAmount),
      lastPaidAt: r.lastPaidAt ?? null,
      planKind: r.planKind == null ? null : String(r.planKind),
      mpAmount: r.mpAmount == null ? null : num(r.mpAmount),
      paidThisMonth: num(r.paidThisMonth) === 1,
      dueThisMonth: num(r.dueThisMonth) === 1,
    }));
  },

  async mercadoPago() {
    const [price] = await select(
      `SELECT value, "updatedAt" FROM "Environments" WHERE key = 'MERCADO_PAGO_PRICE' LIMIT 1`
    );
    const [plans] = await select(
      `SELECT MAX("updatedAt") AS "lastPlanUpdateAt"
       FROM "SubscriptionPlans"
       WHERE COALESCE(provider::text, 'mercadopago') = 'mercadopago'
         AND COALESCE("mpPreapprovalId", '') NOT LIKE 'admin-%'
         AND COALESCE("mpPreapprovalId", '') NOT LIKE 'owner-%'`
    );
    return {
      price: price ? num(price.value) : null,
      priceUpdatedAt: price?.updatedAt ?? null,
      lastPlanUpdateAt: plans?.lastPlanUpdateAt ?? null,
    };
  },
});
