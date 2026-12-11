/**
 * Tipo de plan de una suscripción (preapproval) de Mercado Pago: la membresía PRO o
 * "Empresa Amiga" (aporte de empresas, ~10 veces el precio de PRO, que NO da PRO).
 *
 * Única fuente de la regla. La usan el sync de MP, el webhook, la reconciliación del panel,
 * la vinculación manual, la cancelación desde la app, el cálculo de is_pro/vip y el dashboard.
 *
 * Señales, en orden (datos de prod 2026-12: Empresa Amiga = plan a050af34… con 30000; PRO =
 * planes eaeae5ad… y 2c938084… o sin plan id, todos con 3000; ninguna de 30000 sin plan id):
 *  1. `preapproval_plan_id` de Empresa Amiga (MP_EMPRESA_AMIGA_PLAN_IDS, CSV; default el de prod).
 *  2. `preapproval_plan_id` de PRO (MP_PRO_PLAN_IDS, CSV; default los dos de prod).
 *  3. Monto (`auto_recurring.transaction_amount`) >= MP_EMPRESA_AMIGA_MIN_AMOUNT (default 15000
 *     ARS): Empresa Amiga.
 *  4. `reason` que menciona "Empresa Amiga": Empresa Amiga.
 *  5. Checkout creado por este backend (sin plan id y `reason` = PRO_CHECKOUT_REASON) o monto
 *     menor al umbral: PRO.
 * Si no hay ninguna señal (no se pudo leer MP o faltan datos) el tipo queda `null`
 * (desconocido) y da PRO: nunca se quita PRO por un caso ambiguo (se loguea en el sync).
 */

export const MP_PLAN_KINDS = ["pro", "empresa_amiga"] as const;
export type MpPlanKind = (typeof MP_PLAN_KINDS)[number];

/** `reason` con el que CreateSubscriptionAction (gateway HTTP) crea los checkouts de PRO. */
export const PRO_CHECKOUT_REASON = "Membresía Underc0de PRO";

export const DEFAULT_EMPRESA_AMIGA_MIN_AMOUNT = 15000;
/** Plan "Empresa Amiga" en la cuenta de MP de Underc0de (verificado en prod). */
export const DEFAULT_EMPRESA_AMIGA_PLAN_IDS = ["a050af34a38f44dbbe2d8f86e5e298b5"];
/** Planes de PRO en la cuenta de MP (además de los checkouts sin plan creados por el backend). */
export const DEFAULT_PRO_PLAN_IDS = [
  "eaeae5ad59724e12b1a27bc361f91f94",
  "2c9380849007280c01903e5c9bfe0ee7",
];

export type MpPlanKindConfig = {
  empresaAmigaPlanIds: string[];
  proPlanIds: string[];
  empresaAmigaMinAmount: number;
};

const csv = (value: string | undefined): string[] =>
  String(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export const readMpPlanKindConfig = (
  env: Record<string, string | undefined> = process.env
): MpPlanKindConfig => {
  const min = Number(env.MP_EMPRESA_AMIGA_MIN_AMOUNT);
  return {
    empresaAmigaPlanIds: env.MP_EMPRESA_AMIGA_PLAN_IDS?.trim()
      ? csv(env.MP_EMPRESA_AMIGA_PLAN_IDS)
      : DEFAULT_EMPRESA_AMIGA_PLAN_IDS,
    proPlanIds: env.MP_PRO_PLAN_IDS?.trim() ? csv(env.MP_PRO_PLAN_IDS) : DEFAULT_PRO_PLAN_IDS,
    empresaAmigaMinAmount:
      Number.isFinite(min) && min > 0 ? min : DEFAULT_EMPRESA_AMIGA_MIN_AMOUNT,
  };
};

export type MpPlanClassification = {
  kind: MpPlanKind | null;
  /** Qué señal decidió (para logs y el script de impacto). */
  signal:
    | "plan_id_empresa"
    | "plan_id_pro"
    | "own_checkout_reason"
    | "reason_empresa"
    | "amount_empresa"
    | "amount_pro"
    | "unknown";
  amount: number | null;
  reason: string | null;
  preapprovalPlanId: string | null;
};

const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Clasifica un preapproval de MP (detalle o resultado de preapproval/search). */
export const classifyMpPreapproval = (
  detail: any,
  config: MpPlanKindConfig = readMpPlanKindConfig()
): MpPlanClassification => {
  const rawPlanId = detail?.preapproval_plan_id;
  const preapprovalPlanId =
    rawPlanId != null && String(rawPlanId).trim() !== ""
      ? String(rawPlanId).trim().slice(0, 64)
      : null;
  const rawReason = typeof detail?.reason === "string" ? detail.reason.trim() : "";
  const reason = rawReason ? rawReason.slice(0, 255) : null;
  const amountNum = Number(detail?.auto_recurring?.transaction_amount);
  const amount = Number.isFinite(amountNum) && amountNum > 0 ? amountNum : null;
  const base = { amount, reason, preapprovalPlanId };

  if (preapprovalPlanId && config.empresaAmigaPlanIds.includes(preapprovalPlanId)) {
    return { kind: "empresa_amiga", signal: "plan_id_empresa", ...base };
  }
  if (preapprovalPlanId && config.proPlanIds.includes(preapprovalPlanId)) {
    return { kind: "pro", signal: "plan_id_pro", ...base };
  }
  if (amount != null && amount >= config.empresaAmigaMinAmount) {
    return { kind: "empresa_amiga", signal: "amount_empresa", ...base };
  }
  if (reason && /empresa\s*amiga/.test(normalize(reason))) {
    return { kind: "empresa_amiga", signal: "reason_empresa", ...base };
  }
  if (!preapprovalPlanId && reason && normalize(reason) === normalize(PRO_CHECKOUT_REASON)) {
    return { kind: "pro", signal: "own_checkout_reason", ...base };
  }
  if (amount != null) {
    return { kind: "pro", signal: "amount_pro", ...base };
  }
  return { kind: null, signal: "unknown", ...base };
};

/**
 * Columnas de SubscriptionPlans que guardan la clasificación y sus señales. Si esta lectura no
 * pudo clasificar (kind null), no se pisa lo guardado antes: devuelve un objeto vacío.
 */
export const mpPlanKindColumns = (c: MpPlanClassification) =>
  c.kind == null
    ? {}
    : {
        planKind: c.kind,
        mpAmount: c.amount,
        mpReason: c.reason,
        mpPreapprovalPlanId: c.preapprovalPlanId,
      };

/** Tipo efectivo: el recién leído o, si no se pudo clasificar, el guardado en la fila. */
export const effectivePlanKind = (
  c: MpPlanClassification,
  storedRow?: any
): MpPlanKind | null => {
  if (c.kind != null) return c.kind;
  const stored = storedRow?.planKind ?? storedRow?.toJSON?.()?.planKind ?? null;
  return stored === "pro" || stored === "empresa_amiga" ? stored : null;
};

/** Un tipo de plan da PRO salvo Empresa Amiga. Desconocido (null) da PRO: no se quita por duda. */
export const planKindGivesPro = (kind: string | null | undefined): boolean =>
  kind !== "empresa_amiga";

/** Fila de SubscriptionPlans (o detalle ya clasificado) que no es Empresa Amiga. */
export const planRowGivesPro = (plan: any): boolean => planKindGivesPro(plan?.planKind);

/** Estado de MP mapeado + tipo: ¿esta suscripción le da PRO a su dueño? */
export const mpSubscriptionGivesPro = (
  mappedStatus: string,
  kind: string | null | undefined
): boolean => mappedStatus === "ACTIVE" && planKindGivesPro(kind);

/** Loguea (sin datos personales) los preapprovals que no se pudieron clasificar. */
export const logUnknownPlanKind = (
  context: string,
  preapprovalId: string,
  c: MpPlanClassification
) => {
  if (c.kind != null) return;
  console.warn(`[${context}] tipo de plan desconocido; se mantiene PRO por defecto`, {
    preapprovalId,
    preapprovalPlanId: c.preapprovalPlanId,
    amount: c.amount,
  });
};

/**
 * Para reportes (dashboard): ¿la fila es Empresa Amiga? Usa el tipo guardado; si todavía no se
 * clasificó (antes del primer sync), cae al monto con el mismo umbral que classifyMpPreapproval.
 */
export const isEmpresaAmigaForReport = (
  row: { planKind?: string | null; amount?: number | null },
  config: MpPlanKindConfig = readMpPlanKindConfig()
): boolean => {
  if (row.planKind === "empresa_amiga") return true;
  if (row.planKind === "pro") return false;
  const amount = Number(row.amount ?? 0);
  return Number.isFinite(amount) && amount >= config.empresaAmigaMinAmount;
};
