import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import type { IDashboardStatsRepository } from "../../infrastructure/repository/DashboardStatsRepository.js";
import { TZ } from "../../infrastructure/repository/DashboardStatsRepository.js";
import { isEmpresaAmigaForReport } from "../../../subscriptionPlan/core/domain/mpPlanKind.js";
import {
  activeMercadoPagoPlan,
  classifyProSource,
  computePayerFlow,
  type ProSource,
} from "../domain/proBreakdown.js";

const MONTHS = 12;
const CACHE_MS = 60_000;

/** YYYY-MM de los últimos `n` meses (incluido el actual) en hora argentina. */
export const lastMonths = (n: number, now = new Date()): string[] => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year")?.value);
  const m = Number(parts.find((p) => p.type === "month")?.value);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
};

/** MM-DD de hoy y los próximos `days - 1` días (hora argentina). */
const nextMonthDays = (days: number, now = new Date()): string[] => {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, month: "2-digit", day: "2-digit" });
  const out: string[] = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(now.getTime() + i * 86_400_000);
    const parts = fmt.formatToParts(d);
    out.push(
      `${parts.find((p) => p.type === "month")?.value}-${parts.find((p) => p.type === "day")?.value}`
    );
  }
  return out;
};

/** Próxima ejecución del cron diario de sync MP (03:00 ART = 06:00 UTC). */
const nextCronRun = (now = new Date()): string => {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 6, 0, 0));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
};

const fill = <T extends { month: string }>(months: string[], rows: T[], empty: Omit<T, "month">) => {
  const map = new Map(rows.map((r) => [r.month, r]));
  return months.map((month) => map.get(month) ?? ({ month, ...empty } as T));
};

export interface IGetDashboardStatsAction {
  execute(options?: { fresh?: boolean }): Promise<unknown>;
}

export const GetDashboardStatsAction = (
  statsRepository: IDashboardStatsRepository,
  userRepository: IUserRepository
): IGetDashboardStatsAction => {
  let cache: { at: number; data: unknown } | null = null;

  const compute = async () => {
    const months = lastMonths(MONTHS);
    const today = new Date();
    const startOfToday = new Date(today);
    startOfToday.setHours(0, 0, 0, 0);

    const [
      usersSummary,
      signups,
      countries,
      revenue,
      payerRows,
      revenueTotals,
      latestPayments,
      birthdays,
      merchants,
      notifications,
      raffles,
      events,
      bingo,
      adminUsers,
      mercadoPago,
      candidates,
      activeMp,
    ] = await Promise.all([
      statsRepository.usersSummary(),
      statsRepository.signupsByMonth(MONTHS),
      statsRepository.usersByCountry(8),
      statsRepository.revenueByMonth(MONTHS),
      statsRepository.payerMonths(),
      statsRepository.revenueTotals(),
      statsRepository.latestPayments(10),
      statsRepository.birthdaysOn(nextMonthDays(7)),
      statsRepository.merchants(),
      statsRepository.notifications(),
      statsRepository.raffles(),
      statsRepository.events(),
      statsRepository.bingo(),
      statsRepository.adminUsers(),
      statsRepository.mercadoPago(),
      userRepository.listSubscriptionCandidates
        ? userRepository.listSubscriptionCandidates({})
        : Promise.resolve([]),
      statsRepository.activeMpSubscriptions(),
    ]);

    // --- PRO (misma lógica que GET /users y /users/metrics) ---
    const breakdown: Record<ProSource, number> = {
      mercadopago: 0,
      apple: 0,
      panel: 0,
      cancelledInPeriod: 0,
      other: 0,
    };
    let proTotal = 0;
    let cancelledNoAccess = 0;
    let pendingCheckout = 0;
    let mpOverdue = 0;
    const upcoming: any[] = [];
    const accessEnding: any[] = [];
    const in7 = startOfToday.getTime() + 7 * 86_400_000;
    const in30 = startOfToday.getTime() + 30 * 86_400_000;
    let mrrFromLastPayments = 0;
    let mpPayingCount = 0;
    let next7Count = 0;
    let next30Count = 0;

    for (const u of candidates as any[]) {
      const status = String(u.subscription?.status ?? "").toUpperCase();
      if (!u.vip) {
        if (status === "CANCELLED") cancelledNoAccess += 1;
        if (status === "PENDING") pendingCheckout += 1;
        continue;
      }
      proTotal += 1;
      const source = classifyProSource(u) ?? "other";
      breakdown[source] += 1;
      const userView = {
        id: u.id,
        username: u.username,
        fullName: u.fullName,
      };

      if (source === "mercadopago") {
        const plan = activeMercadoPagoPlan(u);
        const next = plan?.nextPaymentDate ? new Date(plan.nextPaymentDate).getTime() : null;
        const amount = Number(u.subscription?.lastPayment?.amount ?? 0);
        mpPayingCount += 1;
        mrrFromLastPayments += amount > 0 ? amount : Number(mercadoPago.price ?? 0);
        if (u.subscription?.isUpToDate === false) mpOverdue += 1;
        if (next != null && next >= startOfToday.getTime()) {
          if (next < in7) next7Count += 1;
          if (next < in30) {
            next30Count += 1;
            upcoming.push({
              ...userView,
              nextPaymentDate: plan.nextPaymentDate,
              lastAmount: amount || null,
            });
          }
        }
      }
      if (source === "cancelledInPeriod") {
        const end = u.subscription?.nextPaymentDate;
        if (end && new Date(end).getTime() < in30) {
          accessEnding.push({ ...userView, accessUntil: end });
        }
      }
    }
    upcoming.sort((a, b) => new Date(a.nextPaymentDate).getTime() - new Date(b.nextPaymentDate).getTime());
    accessEnding.sort((a, b) => new Date(a.accessUntil).getTime() - new Date(b.accessUntil).getTime());

    // --- Altas / bajas / churn a partir de pagos ---
    const flow = computePayerFlow(payerRows, months);
    const completed = flow.slice(0, -1).filter((f) => f.churnRate != null);
    const lastCompleted = completed[completed.length - 1] ?? null;
    const avgChurn3 = completed.slice(-3);
    const churnAvg =
      avgChurn3.length > 0
        ? Math.round((avgChurn3.reduce((s, f) => s + (f.churnRate ?? 0), 0) / avgChurn3.length) * 10) / 10
        : null;

    const revenueSeries = fill(months, revenue, { amount: 0, payments: 0, payers: 0 });

    // Cumpleaños: ordenados empezando por hoy.
    const order = nextMonthDays(7);
    const birthdaysSorted = (birthdays as any[])
      .map((b) => ({
        id: b.id,
        username: b.username,
        displayName: [b.name, b.lastname].filter(Boolean).join(" ").trim() || b.username,
        phone: b.phone?.trim() || null,
        birthday: b.birthday,
        daysFromToday: order.indexOf(b.monthDay),
      }))
      .sort((a, b) => a.daysFromToday - b.daysFromToday);

    // ---- Miembros que pagan por Mercado Pago (número principal del dashboard) ----
    // Membresía PRO vs. Empresa Amiga: misma regla que decide el PRO (mpPlanKind.ts): el tipo
    // guardado por el sync de MP y, si todavía no se clasificó, el monto. Personas = usuarios
    // distintos + suscripciones sin usuario vinculado (pagadores todavía no asociados).
    const proPrice = Number((mercadoPago as any)?.price ?? 0) || 3000;
    const isCompany = (s: (typeof activeMp)[number]) =>
      isEmpresaAmigaForReport({ planKind: s.planKind, amount: s.mpAmount ?? s.lastAmount });
    const mpPro = activeMp.filter((s) => !isCompany(s));
    const mpCompanies = activeMp.filter((s) => isCompany(s));
    const linkedProUsers = new Set(mpPro.filter((s) => s.userId != null).map((s) => s.userId));
    const unlinkedPro = mpPro.filter((s) => s.userId == null).length;
    const linkedProSubs = mpPro.length - unlinkedPro;
    const sumAmounts = (list: typeof activeMp) =>
      Math.round(list.reduce((a, s) => a + (s.lastAmount > 0 ? s.lastAmount : proPrice), 0));
    const mpPaying = {
      members: linkedProUsers.size + unlinkedPro,
      subscriptions: mpPro.length,
      unlinked: unlinkedPro,
      duplicatePayers: linkedProSubs - linkedProUsers.size,
      mrrPro: sumAmounts(mpPro),
      companies: mpCompanies.length,
      mrrCompanies: sumAmounts(mpCompanies),
      mrrTotal: sumAmounts(activeMp),
    };

    // ---- Cobranza del mes (PRO + Empresas Amigas) ----
    // Cobrado: pagos aprobados registrados este mes. Falta: suscripciones activas que todavía
    // no pagaron este mes y cuyo próximo cobro cae dentro del mes (incluye atrasados).
    // Estimado = cobrado + falta.
    const pending = activeMp.filter((s) => !s.paidThisMonth && s.dueThisMonth);
    const pendingPro = pending.filter((s) => !isCompany(s));
    const pendingCompanies = pending.filter((s) => isCompany(s));
    const collected = Math.round(Number(revenueTotals.thisMonth) || 0);
    const toCollect = sumAmounts(pending);
    const monthCollection = {
      collected,
      toCollect,
      estimated: collected + toCollect,
      pendingSubscriptions: pending.length,
      pendingPro: { count: pendingPro.length, amount: sumAmounts(pendingPro) },
      pendingCompanies: { count: pendingCompanies.length, amount: sumAmounts(pendingCompanies) },
      progressPct: collected + toCollect > 0 ? Math.round((collected / (collected + toCollect)) * 1000) / 10 : 0,
    };

    return {
      generatedAt: new Date().toISOString(),
      mpPaying,
      monthCollection,
      timezone: TZ,
      users: {
        ...usersSummary,
        byCountry: countries,
        signupsByMonth: fill(months, signups, { count: 0 }),
      },
      pro: {
        total: proTotal,
        breakdown,
        cancelledNoAccess,
        pendingCheckout,
        mpOverdue,
        conversionRate: usersSummary.total
          ? Math.round((proTotal / usersSummary.total) * 1000) / 10
          : 0,
      },
      subscriptions: {
        // El mes en curso es parcial: las bajas se confirman recién cuando termina.
        flowByMonth: flow.map((f, i) =>
          i === flow.length - 1
            ? { ...f, lostPayers: null, churnRate: null, partial: true }
            : { ...f, partial: false }
        ),
        churnLastMonth: lastCompleted
          ? { month: lastCompleted.month, rate: lastCompleted.churnRate, lost: lastCompleted.lostPayers }
          : null,
        churnAvg3m: churnAvg,
      },
      revenue: {
        ...revenueTotals,
        byMonth: revenueSeries,
        mrrEstimate: Math.round(mrrFromLastPayments),
        mrrPayingSubscribers: mpPayingCount,
        arpu: mpPayingCount ? Math.round(mrrFromLastPayments / mpPayingCount) : 0,
        latestPayments,
      },
      upcoming: {
        next7: next7Count,
        next30: next30Count,
        charges: upcoming.slice(0, 15),
        accessEnding: accessEnding.slice(0, 10),
      },
      birthdays: birthdaysSorted,
      mercadoPago: {
        ...mercadoPago,
        lastPaymentAt: revenueTotals.lastPaidAt,
        lastPaymentRecordedAt: revenueTotals.lastRecordedAt,
        nextScheduledSync: nextCronRun(),
        scheduleLabel: "Todos los días a las 03:00 (hora Argentina)",
      },
      merchants,
      notifications,
      raffles,
      events,
      bingo,
      adminUsers,
    };
  };

  return {
    async execute(options) {
      if (!options?.fresh && cache && Date.now() - cache.at < CACHE_MS) {
        return cache.data;
      }
      const data = await compute();
      cache = { at: Date.now(), data };
      return data;
    },
  };
};
