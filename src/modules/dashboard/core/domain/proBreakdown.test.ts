import test from "node:test";
import assert from "node:assert/strict";
import { classifyProSource, computePayerFlow } from "./proBreakdown.js";

test("classifyProSource: concesión del panel tiene prioridad", () => {
  const user = {
    vip: true,
    subscriptionPlans: [
      { id: 1, status: "ACTIVE", mpPreapprovalId: "admin-5", createdAt: "2026-01-01" },
      { id: 2, status: "ACTIVE", mpPreapprovalId: "abc123", createdAt: "2026-02-01" },
    ],
  };
  assert.equal(classifyProSource(user), "panel");
});

test("classifyProSource: MP, Apple, cancelada en período y no VIP", () => {
  assert.equal(
    classifyProSource({ vip: true, subscriptionPlans: [{ id: 1, status: "ACTIVE", mpPreapprovalId: "abc" }] }),
    "mercadopago"
  );
  assert.equal(
    classifyProSource({
      vip: true,
      subscriptionPlans: [{ id: 1, status: "ACTIVE", provider: "apple", mpPreapprovalId: "apple-1" }],
    }),
    "apple"
  );
  assert.equal(
    classifyProSource({
      vip: true,
      subscription: { isUpToDate: true },
      subscriptionPlans: [{ id: 1, status: "CANCELLED", mpPreapprovalId: "abc" }],
    }),
    "cancelledInPeriod"
  );
  assert.equal(classifyProSource({ vip: true, subscriptionPlans: [] }), "other");
  assert.equal(classifyProSource({ vip: false, subscriptionPlans: [] }), null);
});

test("computePayerFlow: altas, bajas y churn", () => {
  const rows = [
    { userId: 1, month: "2026-01" },
    { userId: 2, month: "2026-01" },
    { userId: 1, month: "2026-02" },
    { userId: 3, month: "2026-02" },
  ];
  const [feb] = computePayerFlow(rows, ["2026-02"]);
  assert.equal(feb.payers, 2);
  assert.equal(feb.newPayers, 1);
  assert.equal(feb.lostPayers, 1);
  assert.equal(feb.churnRate, 50);
});
