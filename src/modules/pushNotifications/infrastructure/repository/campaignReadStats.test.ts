import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReadStatsMap, campaignIdsOf } from "./campaignReadStats.js";

test("campaignIdsOf: solo ids enteros positivos y sin repetir", () => {
  assert.deepEqual(
    campaignIdsOf([{ id: 3 }, { id: "4" }, { id: 3 }, { id: 0 }, { id: -1 }, { id: "x" }, {}]),
    [3, 4],
  );
});

test("buildReadStatsMap: cuenta leídas y calcula el porcentaje", () => {
  const map = buildReadStatsMap([
    { campaignId: 7, inboxCount: "200", readCount: "37" },
    { campaignId: "8", inboxCount: 3, readCount: 0 },
  ]);
  assert.deepEqual(map.get(7), { inboxCount: 200, readCount: 37, readRate: 18.5 });
  assert.deepEqual(map.get(8), { inboxCount: 3, readCount: 0, readRate: 0 });
});

test("buildReadStatsMap: ignora filas inválidas y nunca da más leídas que recibidas", () => {
  const map = buildReadStatsMap([
    { campaignId: null, inboxCount: 5, readCount: 5 },
    { campaignId: 9, inboxCount: 2, readCount: 9 },
    { campaignId: 10, inboxCount: "abc", readCount: -3 },
  ]);
  assert.equal(map.size, 2);
  assert.deepEqual(map.get(9), { inboxCount: 2, readCount: 2, readRate: 100 });
  assert.deepEqual(map.get(10), { inboxCount: 0, readCount: 0, readRate: null });
});
