import test from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  averageCompletedDays,
  buildRaffleParticipation,
  buildRetention,
  countIntersection,
  fillDailySeries,
  pct,
} from "./engagementMetrics.js";

test("addDays cruza meses y años", () => {
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("pct redondea a un decimal y devuelve null sin denominador", () => {
  assert.equal(pct(779, 4325), 18);
  assert.equal(pct(131, 4325), 3);
  assert.equal(pct(1, 3), 33.3);
  assert.equal(pct(5, 0), null);
});

test("fillDailySeries completa días sin actividad con 0", () => {
  const s = fillDailySeries("2026-12-08", 4, [
    { date: "2026-12-06", users: 10 },
    { date: "2026-12-08", users: 3 },
  ]);
  assert.deepEqual(s, [
    { date: "2026-12-05", users: 0 },
    { date: "2026-12-06", users: 10 },
    { date: "2026-12-07", users: 0 },
    { date: "2026-12-08", users: 3 },
  ]);
});

test("averageCompletedDays excluye el día en curso", () => {
  const s = [{ users: 10 }, { users: 20 }, { users: 30 }, { users: 1 }];
  assert.equal(averageCompletedDays(s, 2), 25);
  assert.equal(averageCompletedDays([{ users: 5 }], 7), null);
});

test("buildRetention: solo cohortes maduras y posteriores al inicio del registro", () => {
  const rows = [
    { cohort: "2026-09-28", size: 50, d7: 40, d30: 30 }, // anterior al registro → null
    { cohort: "2026-10-05", size: 100, d7: 40, d30: 20 },
    { cohort: "2026-10-12", size: 50, d7: 10, d30: 5 },
    { cohort: "2026-11-23", size: 80, d7: 16, d30: 0 }, // D7 maduro, D30 no
    { cohort: "2026-12-07", size: 20, d7: 0, d30: 0 }, // nada maduro todavía
  ];
  const r = buildRetention(rows, "2026-12-14", "2026-10-05");
  const byCohort = Object.fromEntries(r.cohorts.map((c) => [c.cohort, c]));
  assert.equal(byCohort["2026-09-28"].d7Pct, null);
  assert.equal(byCohort["2026-10-05"].d7Pct, 40);
  assert.equal(byCohort["2026-10-05"].d30Pct, 20);
  assert.equal(byCohort["2026-11-23"].d7Pct, 20);
  assert.equal(byCohort["2026-11-23"].d30Pct, null);
  assert.equal(byCohort["2026-12-07"].d7, null);
  // Ponderado: D7 = (40+10+16)/(100+50+80); D30 = (20+5)/(100+50)
  assert.equal(r.d7Avg, pct(66, 230));
  assert.equal(r.d30Avg, pct(25, 150));
});

test("buildRetention: límite exacto de madurez (cohorte + 6 + 13 días)", () => {
  const rows = [{ cohort: "2026-11-02", size: 10, d7: 5, d30: 0 }];
  // cohort + 19 = 2026-11-21: recién es medible cuando hoy es posterior.
  assert.equal(buildRetention(rows, "2026-11-21", "2026-11-01").cohorts[0].d7Pct, null);
  assert.equal(buildRetention(rows, "2026-11-22", "2026-11-01").cohorts[0].d7Pct, 50);
});

test("buildRetention sin registro de actividad no inventa valores", () => {
  const r = buildRetention([{ cohort: "2026-01-05", size: 10, d7: 0, d30: 0 }], "2026-12-08", null);
  assert.equal(r.d7Avg, null);
  assert.equal(r.cohorts[0].d7Pct, null);
});

test("buildRaffleParticipation: participantes únicos / MAU del mes", () => {
  const out = buildRaffleParticipation(
    ["2026-10", "2026-11", "2026-12"],
    [
      { month: "2026-10", users: 300 },
      { month: "2026-11", users: 250 },
      { month: "2026-12", users: 40 },
    ],
    [
      { month: "2026-11", users: 1000 },
      { month: "2026-12", users: 400 },
    ],
    "2026-11-15"
  );
  assert.deepEqual(out, [
    { month: "2026-10", participants: 300, mau: null, rate: null },
    { month: "2026-11", participants: 250, mau: 1000, rate: 25 },
    { month: "2026-12", participants: 40, mau: 400, rate: 10 },
  ]);
});

test("countIntersection cuenta PRO activos sin duplicar", () => {
  assert.equal(countIntersection([1, 2, 3, 3], [3, 4, 1, 1]), 2);
});

test("mondayOf devuelve el lunes de la semana", async () => {
  const { mondayOf } = await import("./engagementMetrics.js");
  assert.equal(mondayOf("2026-12-08"), "2026-12-07"); // martes
  assert.equal(mondayOf("2026-12-13"), "2026-12-07"); // domingo
  assert.equal(mondayOf("2026-12-07"), "2026-12-07");
});
