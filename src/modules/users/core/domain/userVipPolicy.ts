import {
  isInternalPreapprovalId,
  isMpManagedPreapprovalId,
} from "../../../subscriptionPlan/core/domain/subscriptionPlanHelpers.js";
import { planRowGivesPro } from "../../../subscriptionPlan/core/domain/mpPlanKind.js";

const toPlanRow = (sub: any) =>
  sub && typeof sub.toJSON === "function" ? sub.toJSON() : sub;

/** PRO otorgado desde el panel (admin-*) o collector (owner-*), sin MercadoPago. */
export const userHasActiveInternalGrant = (
  plans: any[] | undefined
): boolean => {
  if (!plans?.length) return false;
  return plans
    .map(toPlanRow)
    .some(
      (p) =>
        p?.status === "ACTIVE" &&
        isInternalPreapprovalId(p.mpPreapprovalId)
    );
};

export const resolveUserVip = (params: {
  is_pro: boolean | number | null | undefined;
  activeSubscription: any | null;
  cancelledSubscription: any | null;
  isUpToDate: boolean | null;
  subscriptionPlans?: any[];
}): boolean => {
  if (userHasActiveInternalGrant(params.subscriptionPlans)) {
    return true;
  }

  const userIsPro = Boolean(params.is_pro);
  const active = params.activeSubscription;
  const cancelled = params.cancelledSubscription;

  // `activeSubscription`/`cancelledSubscription` ya vienen sin planes Empresa Amiga
  // (pickLatestActiveSubscription / pickLatestCancelledSubscription); el chequeo se repite acá
  // por si otro llamador pasa una fila sin filtrar.
  const paidActiveSubscription =
    !!active &&
    active.status === "ACTIVE" &&
    (active.provider === "apple" ||
      (isMpManagedPreapprovalId(active.mpPreapprovalId) && planRowGivesPro(active)));

  const activeProVip =
    !!active &&
    (userIsPro || params.isUpToDate !== false || paidActiveSubscription);

  const proFromCancelled = !!cancelled && params.isUpToDate === true;

  return (
    activeProVip ||
    proFromCancelled ||
    (userIsPro && !active && !cancelled)
  );
};

/**
 * Un plan ACTIVE que da PRO: grant interno (admin-/owner-), Apple o Mercado Pago que no sea
 * Empresa Amiga (ver mpPlanKind.ts; tipo desconocido da PRO).
 * Es la misma regla que usa el sync nocturno para no revocar (planes ACTIVE en la base; el sync
 * cancela antes los ACTIVE de MP que ya no están authorized).
 */
const isEntitlingActivePlan = (p: any): boolean => {
  if (p?.status !== "ACTIVE") return false;
  if (isInternalPreapprovalId(p.mpPreapprovalId)) return true;
  const provider = String(p.provider ?? "mercadopago").toLowerCase();
  if (provider === "apple") return true;
  return (
    provider === "mercadopago" &&
    isMpManagedPreapprovalId(p.mpPreapprovalId) &&
    planRowGivesPro(p)
  );
};

/** Exportado para el dashboard, el recordatorio de checkout y los tests. */
export const planGivesActivePro = (plan: any): boolean =>
  isEntitlingActivePlan(toPlanRow(plan));

/** Alguno de los planes del usuario le da PRO. */
export const userHasActiveEntitlement = (plans: any[] | undefined): boolean =>
  (plans ?? []).map(toPlanRow).some(isEntitlingActivePlan);

/**
 * is_pro tras sincronizar un preapproval de MP: se calcula sobre TODAS las suscripciones del
 * usuario. `mpWouldBePro` es el estado recién leído de MP para `currentPreapprovalId`; la fila de
 * ese preapproval en `plans` se ignora (puede estar desactualizada) y vale `mpWouldBePro`.
 * Así un checkout PENDING nuevo o uno viejo cancelado no bajan el PRO de una suscripción
 * autorizada, Apple activa o grant interno.
 */
export const resolveIsProAfterMpSync = (
  mpWouldBePro: boolean,
  plans: any[] | undefined,
  currentPreapprovalId?: string | null
): boolean => {
  if (mpWouldBePro) return true;
  const current =
    currentPreapprovalId != null ? String(currentPreapprovalId) : null;
  const others = (plans ?? [])
    .map(toPlanRow)
    .filter((p) => current == null || String(p?.mpPreapprovalId ?? "") !== current);
  return userHasActiveEntitlement(others);
};

/** Fecha lejana para suscripciones vitalicias / admin (sin cobro MP). */
export const lifetimeNextPaymentDate = (): Date =>
  new Date("2099-12-31T00:00:00.000Z");

const planRecency = (p: any): number =>
  p?.createdAt ? new Date(p.createdAt).getTime() : 0;

/**
 * Plan PENDING más reciente que debe mostrarse cuando no hay ACTIVE y es más nuevo que el último
 * CANCELLED. Sin esto, un checkout pagado pero aún no sincronizado se ve como "cancelada" y la app
 * no dispara el refresh (solo lo hace ante PENDING).
 */
export const pickPendingToDisplay = (
  plans: any[] | undefined,
  activeSubscription: any | null,
  cancelledSubscription: any | null
): any | null => {
  if (activeSubscription || !plans?.length) return null;
  const pendings = plans.map(toPlanRow).filter((p) => p?.status === "PENDING");
  if (!pendings.length) return null;
  const latest = pendings.reduce((best, p) => {
    const bt = planRecency(best);
    const pt = planRecency(p);
    if (pt > bt) return p;
    if (pt === bt && Number(p?.id) > Number(best?.id)) return p;
    return best;
  });
  if (!cancelledSubscription) return latest;
  const lt = planRecency(latest);
  const ct = planRecency(cancelledSubscription);
  return lt > ct || (lt === ct && Number(latest.id) > Number(cancelledSubscription.id))
    ? latest
    : null;
};

/** Vista `subscription` para un PENDING a mostrar (solo si el usuario no es VIP). */
export const buildPendingSubscriptionView = (
  plans: any[] | undefined,
  activeSubscription: any | null,
  cancelledSubscription: any | null,
  vip: boolean
) => {
  if (vip) return null;
  const pending = pickPendingToDisplay(
    plans,
    activeSubscription,
    cancelledSubscription
  );
  if (!pending) return null;
  return {
    id: pending.id,
    status: "PENDING",
    rawStatus: "PENDING",
    provider: pending.provider ?? "mercadopago",
    startedAt: pending.startedAt,
    nextPaymentDate: pending.nextPaymentDate ?? null,
    isUpToDate: null,
    lastPayment: null,
  };
};
