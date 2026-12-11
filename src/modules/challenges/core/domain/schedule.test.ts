import assert from "node:assert/strict";
import test from "node:test";
import { addDays } from "../../../gamification/core/domain/argentinaDay.js";
import { nextDayStartsAt, pickChallengeForDay, ScheduleCandidate } from "./schedule.js";

const bank = (n: number): ScheduleCandidate[] =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, rotationOrder: i + 1 }));

/** Simula N días seguidos con la misma regla que usa el servicio. */
const simulate = (candidates: ScheduleCandidate[], days: number) => {
  const lastUsed = new Map<number, string>();
  let previousId: number | null = null;
  const out: number[] = [];
  let day = "2026-12-12";
  for (let i = 0; i < days; i++) {
    const id: number = pickChallengeForDay({ candidates, lastUsed, previousId })!;
    out.push(id);
    lastUsed.set(id, day);
    previousId = id;
    day = addDays(day, 1);
  }
  return out;
};

test("rotación: recorre todo el banco antes de repetir, en orden", () => {
  const picks = simulate(bank(30), 60);
  assert.deepEqual(picks.slice(0, 30), bank(30).map((c) => c.id));
  assert.equal(new Set(picks.slice(0, 30)).size, 30);
  assert.deepEqual(picks.slice(30), picks.slice(0, 30));
});

test("rotación: nunca repite dos días seguidos", () => {
  for (const n of [2, 3, 7, 30]) {
    const picks = simulate(bank(n), 100);
    for (let i = 1; i < picks.length; i++) assert.notEqual(picks[i], picks[i - 1]);
  }
});

test("rotación: es determinística (mismo estado → mismo reto)", () => {
  const lastUsed = new Map([[1, "2026-12-10"], [2, "2026-12-11"]]);
  const input = { candidates: bank(5), lastUsed, previousId: 2 };
  assert.equal(pickChallengeForDay(input), pickChallengeForDay(input));
  assert.equal(pickChallengeForDay(input), 3);
});

test("rotación: un reto nuevo (nunca usado) sale antes que los ya usados", () => {
  const lastUsed = new Map([[1, "2026-12-01"], [2, "2026-12-02"]]);
  const candidates = [...bank(2), { id: 9, rotationOrder: 99 }];
  assert.equal(pickChallengeForDay({ candidates, lastUsed, previousId: 2 }), 9);
});

test("rotación: con un solo reto lo repite; sin retos devuelve null", () => {
  assert.equal(pickChallengeForDay({ candidates: bank(1), lastUsed: new Map(), previousId: 1 }), 1);
  assert.equal(pickChallengeForDay({ candidates: [], lastUsed: new Map(), previousId: null }), null);
});

test("nextDayStartsAt: medianoche de Argentina (03:00 UTC del día siguiente)", () => {
  assert.equal(nextDayStartsAt("2026-12-31").toISOString(), "2027-01-01T03:00:00.000Z");
});
