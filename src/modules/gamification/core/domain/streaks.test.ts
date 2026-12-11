import assert from "node:assert/strict";
import test from "node:test";
import {
  addDays,
  parseMonth,
  toArgentinaDay,
  toArgentinaMonth,
} from "./argentinaDay.js";
import { computeStreaks, consecutiveRuns, daysToNextMilestone } from "./streaks.js";

test("toArgentinaDay: 01:30 UTC todavía es el día anterior en Argentina", () => {
  assert.equal(toArgentinaDay(new Date("2026-12-08T01:30:00Z")), "2026-12-07");
});

test("toArgentinaDay: el día cambia exactamente a las 03:00 UTC (00:00 ART)", () => {
  assert.equal(toArgentinaDay(new Date("2026-12-08T02:59:59.999Z")), "2026-12-07");
  assert.equal(toArgentinaDay(new Date("2026-12-08T03:00:00.000Z")), "2026-12-08");
});

test("toArgentinaDay: 23:59 ART del 31/12 sigue siendo el año anterior", () => {
  assert.equal(toArgentinaDay(new Date("2027-01-01T02:59:00Z")), "2026-12-31");
  assert.equal(toArgentinaMonth(new Date("2027-01-01T02:59:00Z")), "2026-12");
});

test("addDays cruza fin de mes y año bisiesto", () => {
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("parseMonth devuelve los límites del mes en hora de Argentina", () => {
  const range = parseMonth("2026-12");
  assert.ok(range);
  assert.equal(range.start.toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(range.end.toISOString(), "2027-01-01T03:00:00.000Z");
  assert.equal(range.firstDay, "2026-12-01");
  assert.equal(range.nextMonthFirstDay, "2027-01-01");
});

test("parseMonth rechaza formatos inválidos", () => {
  for (const value of ["2026-13", "2026-00", "2026-1", "202612", "", null, "abcd-ef"]) {
    assert.equal(parseMonth(value), null, String(value));
  }
});

test("computeStreaks: sin actividad", () => {
  assert.deepEqual(computeStreaks([], "2026-12-08"), {
    current: 0,
    max: 0,
    lastActiveDay: null,
    activeToday: false,
  });
});

test("computeStreaks: racha viva si el último día es hoy", () => {
  const result = computeStreaks(["2026-12-06", "2026-12-07", "2026-12-08"], "2026-12-08");
  assert.equal(result.current, 3);
  assert.equal(result.max, 3);
  assert.equal(result.activeToday, true);
});

test("computeStreaks: la racha sigue si el último día fue ayer (todavía no abrió hoy)", () => {
  const result = computeStreaks(["2026-12-06", "2026-12-07"], "2026-12-08");
  assert.equal(result.current, 2);
  assert.equal(result.activeToday, false);
});

test("computeStreaks: se corta si pasó un día entero sin actividad", () => {
  const result = computeStreaks(["2026-12-05", "2026-12-06"], "2026-12-08");
  assert.equal(result.current, 0);
  assert.equal(result.max, 2);
});

test("computeStreaks: máxima histórica distinta de la actual, con duplicados y desorden", () => {
  const days = [
    "2026-11-01",
    "2026-11-02",
    "2026-11-03",
    "2026-11-04",
    "2026-11-02",
    "2026-12-08",
    "2026-12-07",
  ];
  const result = computeStreaks(days, "2026-12-08");
  assert.equal(result.current, 2);
  assert.equal(result.max, 4);
  assert.equal(result.lastActiveDay, "2026-12-08");
});

test("computeStreaks: racha a través del cambio de mes", () => {
  const result = computeStreaks(["2026-11-29", "2026-11-30", "2026-12-01"], "2026-12-01");
  assert.equal(result.current, 3);
});

test("computeStreaks: cambio de día en Argentina (abrir a las 23:30 y a las 00:10 ART suma 2 días)", () => {
  const night = toArgentinaDay(new Date("2026-12-08T02:30:00Z")); // 07/12 23:30 ART
  const morning = toArgentinaDay(new Date("2026-12-08T03:10:00Z")); // 08/12 00:10 ART
  const result = computeStreaks([night, morning], morning);
  assert.equal(result.current, 2);
});

test("computeStreaks: dos aperturas el mismo día ART (aunque en UTC sean días distintos) cuentan una vez", () => {
  const evening = toArgentinaDay(new Date("2026-12-07T23:00:00Z")); // 20:00 ART
  const lateNight = toArgentinaDay(new Date("2026-12-08T02:00:00Z")); // 23:00 ART
  assert.equal(evening, lateNight);
  assert.equal(computeStreaks([evening, lateNight], evening).current, 1);
});

test("computeStreaks ignora días futuros e inválidos", () => {
  const result = computeStreaks(["2026-12-08", "2026-12-09", "no-es-fecha"], "2026-12-08");
  assert.equal(result.current, 1);
  assert.equal(result.max, 1);
});

test("consecutiveRuns y daysToNextMilestone", () => {
  assert.deepEqual(consecutiveRuns(["2026-12-01", "2026-12-02", "2026-12-04"]), [2, 1]);
  assert.equal(daysToNextMilestone(0), 7);
  assert.equal(daysToNextMilestone(5), 2);
  assert.equal(daysToNextMilestone(7), 7);
});

test("racha: jugar el reto del día cuenta igual que abrir la app (se suman los días)", async () => {
  const { streakDays } = await import("./streaks.js");
  // Abrió la app el 8 y el 9; el 10 solo jugó el reto (sin otra actividad registrada).
  const days = streakDays(["2026-12-08", "2026-12-09"], ["2026-12-10"]);
  assert.deepEqual(days, ["2026-12-08", "2026-12-09", "2026-12-10"]);
  assert.equal(computeStreaks(days, "2026-12-10").current, 3);
  assert.equal(computeStreaks(days, "2026-12-10").activeToday, true);
});

test("racha: la actividad de siempre sigue contando sin jugar el reto", async () => {
  const { streakDays } = await import("./streaks.js");
  const days = streakDays(["2026-12-08", "2026-12-09", "2026-12-10"], []);
  assert.equal(computeStreaks(days, "2026-12-10").current, 3);
});

test("racha: días repetidos o inválidos del reto no inflan la racha", async () => {
  const { streakDays } = await import("./streaks.js");
  const days = streakDays(["2026-12-09"], ["2026-12-09", "2026-12-10", "x", "2026-12-10"]);
  assert.deepEqual(days, ["2026-12-09", "2026-12-10"]);
  assert.equal(computeStreaks(days, "2026-12-10").current, 2);
});
