import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMpPreapproval,
  effectivePlanKind,
  isEmpresaAmigaForReport,
  mpPlanKindColumns,
  mpSubscriptionGivesPro,
  planKindGivesPro,
  readMpPlanKindConfig,
} from "./mpPlanKind.js";
import {
  resolveIsProAfterMpSync,
  resolveUserVip,
  userHasActiveEntitlement,
} from "../../../users/core/domain/userVipPolicy.js";

const cfg = readMpPlanKindConfig({});
const EMPRESA_PLAN = "a050af34a38f44dbbe2d8f86e5e298b5";
const PRO_PLAN = "eaeae5ad59724e12b1a27bc361f91f94";

test("config por defecto: plan ids de prod y umbral 15000; env los reemplaza", () => {
  assert.deepEqual(cfg.empresaAmigaPlanIds, [EMPRESA_PLAN]);
  assert.equal(cfg.proPlanIds.length, 2);
  assert.equal(cfg.empresaAmigaMinAmount, 15000);
  const custom = readMpPlanKindConfig({
    MP_EMPRESA_AMIGA_PLAN_IDS: "x1, x2",
    MP_PRO_PLAN_IDS: "p1",
    MP_EMPRESA_AMIGA_MIN_AMOUNT: "20000",
  });
  assert.deepEqual(custom.empresaAmigaPlanIds, ["x1", "x2"]);
  assert.deepEqual(custom.proPlanIds, ["p1"]);
  assert.equal(custom.empresaAmigaMinAmount, 20000);
  assert.equal(readMpPlanKindConfig({ MP_EMPRESA_AMIGA_MIN_AMOUNT: "basura" }).empresaAmigaMinAmount, 15000);
});

test("clasifica por plan id, monto, reason y checkout propio", () => {
  const c = (d: any) => classifyMpPreapproval(d, cfg);
  assert.equal(c({ preapproval_plan_id: EMPRESA_PLAN, auto_recurring: { transaction_amount: 30000 } }).kind, "empresa_amiga");
  assert.equal(c({ preapproval_plan_id: EMPRESA_PLAN }).signal, "plan_id_empresa");
  assert.equal(c({ preapproval_plan_id: PRO_PLAN, auto_recurring: { transaction_amount: 3000 } }).signal, "plan_id_pro");
  assert.equal(c({ preapproval_plan_id: "otro", auto_recurring: { transaction_amount: 30000 } }).signal, "amount_empresa");
  assert.equal(c({ auto_recurring: { transaction_amount: 15000 } }).kind, "empresa_amiga");
  assert.equal(c({ reason: "Aporte Empresa  Amiga" }).signal, "reason_empresa");
  assert.equal(c({ reason: "Membresía Underc0de PRO" }).signal, "own_checkout_reason");
  assert.equal(c({ reason: "Membresia underc0de pro", auto_recurring: { transaction_amount: 3000 } }).kind, "pro");
  assert.equal(c({ auto_recurring: { transaction_amount: 3000 } }).signal, "amount_pro");
});

test("sin señales (MP ilegible) el tipo es desconocido y sigue dando PRO", () => {
  const unknown = classifyMpPreapproval({ id: "x", status: "authorized" }, cfg);
  assert.equal(unknown.kind, null);
  assert.equal(planKindGivesPro(unknown.kind), true);
  assert.equal(classifyMpPreapproval(null, cfg).kind, null);
  // No pisa lo guardado si no se pudo clasificar.
  assert.deepEqual(mpPlanKindColumns(unknown), {});
  assert.equal(effectivePlanKind(unknown, { planKind: "empresa_amiga" }), "empresa_amiga");
  assert.equal(effectivePlanKind(unknown, { planKind: "basura" }), null);
});

test("mpSubscriptionGivesPro: solo ACTIVE y no Empresa Amiga", () => {
  assert.equal(mpSubscriptionGivesPro("ACTIVE", "pro"), true);
  assert.equal(mpSubscriptionGivesPro("ACTIVE", null), true);
  assert.equal(mpSubscriptionGivesPro("ACTIVE", "empresa_amiga"), false);
  assert.equal(mpSubscriptionGivesPro("PENDING", "pro"), false);
});

test("dashboard: tipo guardado o, sin tipo, monto", () => {
  assert.equal(isEmpresaAmigaForReport({ planKind: "empresa_amiga", amount: 10 }, cfg), true);
  assert.equal(isEmpresaAmigaForReport({ planKind: "pro", amount: 30000 }, cfg), false);
  assert.equal(isEmpresaAmigaForReport({ planKind: null, amount: 30000 }, cfg), true);
  assert.equal(isEmpresaAmigaForReport({ planKind: null, amount: 3000 }, cfg), false);
});

const mp = (id: number, planKind: string | null, status = "ACTIVE") => ({
  id,
  status,
  provider: "mercadopago",
  mpPreapprovalId: `mp-${id}`,
  planKind,
});

test("Empresa Amiga sola no da PRO; con PRO, Apple o grant interno sigue PRO", () => {
  assert.equal(userHasActiveEntitlement([mp(1, "empresa_amiga")]), false);
  assert.equal(userHasActiveEntitlement([mp(1, "empresa_amiga"), mp(2, "pro")]), true);
  assert.equal(userHasActiveEntitlement([mp(1, "empresa_amiga"), mp(2, null)]), true);
  assert.equal(
    userHasActiveEntitlement([
      mp(1, "empresa_amiga"),
      { id: 3, status: "ACTIVE", provider: "apple", mpPreapprovalId: "apple-1" },
    ]),
    true
  );
  assert.equal(
    userHasActiveEntitlement([mp(1, "empresa_amiga"), { id: 4, status: "ACTIVE", mpPreapprovalId: "admin-9" }]),
    true
  );
});

test("resolveIsProAfterMpSync: la Empresa Amiga recién sincronizada no da PRO", () => {
  const plans = [mp(1, "empresa_amiga")];
  assert.equal(resolveIsProAfterMpSync(mpSubscriptionGivesPro("ACTIVE", "empresa_amiga"), plans, "mp-1"), false);
  // Un PRO que se cancela no baja el PRO si la otra es PRO, pero sí si la otra es Empresa Amiga.
  assert.equal(resolveIsProAfterMpSync(false, [mp(1, "pro", "CANCELLED"), mp(2, "pro")], "mp-1"), true);
  assert.equal(resolveIsProAfterMpSync(false, [mp(1, "pro", "CANCELLED"), mp(2, "empresa_amiga")], "mp-1"), false);
});

test("resolveUserVip: una Empresa Amiga activa no es suscripción paga de PRO", () => {
  const empresa = { ...mp(1, "empresa_amiga"), payments: [] };
  assert.equal(
    resolveUserVip({
      is_pro: false,
      activeSubscription: empresa,
      cancelledSubscription: null,
      isUpToDate: false,
      subscriptionPlans: [empresa],
    }),
    false
  );
});
