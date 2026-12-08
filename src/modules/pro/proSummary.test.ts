import { test } from "node:test";
import assert from "node:assert/strict";
import { buildProSummary, createProSummaryCache, parsePrice, roundDownMembers } from "./proSummary.js";

test("roundDownMembers: redondea a la decena y oculta números chicos o inválidos", () => {
  assert.equal(roundDownMembers("131"), 130);
  assert.equal(roundDownMembers(20), 20);
  assert.equal(roundDownMembers(19), 0);
  assert.equal(roundDownMembers("abc"), 0);
  assert.equal(roundDownMembers(-5), 0);
});

test("parsePrice: solo montos positivos con hasta 2 decimales", () => {
  assert.deepEqual(parsePrice("3000"), { amount: 3000, currency: "ARS", period: "month" });
  assert.deepEqual(parsePrice(" 2999.50 "), { amount: 2999.5, currency: "ARS", period: "month" });
  assert.equal(parsePrice("0"), null);
  assert.equal(parsePrice("3.000"), null);
  assert.equal(parsePrice("<script>"), null);
  assert.equal(parsePrice(null), null);
});

test("buildProSummary arma la respuesta", () => {
  const s = buildProSummary({ proCount: 152, priceRaw: "3000" }, new Date("2026-12-08T00:00:00Z"));
  assert.equal(s.members, 150);
  assert.equal(s.price?.amount, 3000);
  assert.equal(s.generatedAt, "2026-12-08T00:00:00.000Z");
});

test("createProSummaryCache: cachea, comparte la consulta en vuelo y usa el último dato si falla", async () => {
  let t = 0;
  let calls = 0;
  let fail = false;
  const get = createProSummaryCache(
    async () => {
      calls++;
      if (fail) throw new Error("db");
      return { proCount: 100 + calls, priceRaw: "3000" };
    },
    { ttlMs: 1000, now: () => new Date(t) },
  );
  const [a, b] = await Promise.all([get(), get()]);
  assert.equal(calls, 1);
  assert.equal(a.members, 100);
  assert.equal(b.members, 100);
  t = 500;
  await get();
  assert.equal(calls, 1);
  t = 2000;
  fail = true;
  const stale = await get();
  assert.equal(calls, 2);
  assert.equal(stale.members, 100);
});
