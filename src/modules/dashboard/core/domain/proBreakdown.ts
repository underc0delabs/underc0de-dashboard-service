import {
  isInternalPreapprovalId,
  isMpManagedPreapprovalId,
} from "../../../subscriptionPlan/core/domain/subscriptionPlanHelpers.js";
import { userHasActiveInternalGrant } from "../../../users/core/domain/userVipPolicy.js";
import { planRowGivesPro } from "../../../subscriptionPlan/core/domain/mpPlanKind.js";

/**
 * Origen del PRO de un usuario ya mapeado con `mapUserWithSubscriptionInfo`
 * (tiene `vip`, `subscription` y `subscriptionPlans`). Mismo orden de prioridad que
 * `resolveUserVip`: primero la concesión interna del panel.
 */
export type ProSource =
  | "panel"
  | "apple"
  | "mercadopago"
  | "cancelledInPeriod"
  | "other";

const toRow = (p: any) => (p && typeof p.toJSON === "function" ? p.toJSON() : p);

/** Solo planes que pueden dar PRO (Empresa Amiga no cuenta como origen del PRO). */
const latestByStatus = (plans: any[], status: string): any | null => {
  const rows = plans.map(toRow).filter((p) => p?.status === status && planRowGivesPro(p));
  if (!rows.length) return null;
  return rows.reduce((best, p) => {
    const bt = best?.createdAt ? new Date(best.createdAt).getTime() : 0;
    const pt = p?.createdAt ? new Date(p.createdAt).getTime() : 0;
    if (pt > bt) return p;
    if (pt === bt && Number(p?.id) > Number(best?.id)) return p;
    return best;
  });
};

export const classifyProSource = (user: any): ProSource | null => {
  if (!user?.vip) return null;
  const plans: any[] = Array.isArray(user.subscriptionPlans) ? user.subscriptionPlans : [];
  if (userHasActiveInternalGrant(plans)) return "panel";
  const active = latestByStatus(plans, "ACTIVE");
  if (active) {
    if (active.provider === "apple") return "apple";
    if (isMpManagedPreapprovalId(active.mpPreapprovalId)) return "mercadopago";
    if (isInternalPreapprovalId(active.mpPreapprovalId)) return "panel";
    return "other";
  }
  if (latestByStatus(plans, "CANCELLED") && user.subscription?.isUpToDate === true) {
    return "cancelledInPeriod";
  }
  return "other";
};

/** Plan ACTIVE más reciente gestionado por Mercado Pago (para próximos cobros). */
export const activeMercadoPagoPlan = (user: any): any | null => {
  const plans: any[] = Array.isArray(user?.subscriptionPlans) ? user.subscriptionPlans : [];
  const active = latestByStatus(plans, "ACTIVE");
  if (!active || active.provider === "apple") return null;
  return isMpManagedPreapprovalId(active.mpPreapprovalId) ? active : null;
};

export type MonthlyPayerRow = { userId: number; month: string };

/**
 * Altas (primer pago), bajas (pagó el mes anterior y no este) y churn por mes,
 * a partir de pares (usuario, mes con pago aprobado).
 */
export const computePayerFlow = (rows: MonthlyPayerRow[], months: string[]) => {
  const byMonth = new Map<string, Set<number>>();
  const firstMonth = new Map<number, string>();
  for (const r of rows) {
    if (!byMonth.has(r.month)) byMonth.set(r.month, new Set());
    byMonth.get(r.month)!.add(r.userId);
    const prev = firstMonth.get(r.userId);
    if (!prev || r.month < prev) firstMonth.set(r.userId, r.month);
  }
  const prevMonthOf = (m: string) => {
    const [y, mo] = m.split("-").map(Number);
    const d = new Date(Date.UTC(y, mo - 2, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  };
  return months.map((month) => {
    const current = byMonth.get(month) ?? new Set<number>();
    const previous = byMonth.get(prevMonthOf(month)) ?? new Set<number>();
    let newPayers = 0;
    current.forEach((id) => {
      if (firstMonth.get(id) === month) newPayers += 1;
    });
    let lost = 0;
    previous.forEach((id) => {
      if (!current.has(id)) lost += 1;
    });
    return {
      month,
      payers: current.size,
      newPayers,
      lostPayers: lost,
      churnRate: previous.size ? Math.round((lost / previous.size) * 1000) / 10 : null,
    };
  });
};
