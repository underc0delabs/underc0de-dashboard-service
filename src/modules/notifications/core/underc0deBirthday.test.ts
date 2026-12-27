import { test } from "node:test";
import assert from "node:assert/strict";
import { buildUnderc0deBirthdayPush, isUnderc0deBirthday, underc0deAge } from "./underc0deBirthday.js";

test("cumpleaños de Underc0de: 5 de enero en hora de Argentina", () => {
  assert.equal(isUnderc0deBirthday(new Date("2027-01-05T13:00:00Z")), true); // 10:00 ART
  assert.equal(isUnderc0deBirthday(new Date("2027-01-06T02:59:00Z")), true); // 23:59 ART del 5
  assert.equal(isUnderc0deBirthday(new Date("2027-01-05T02:00:00Z")), false); // 23:00 ART del 4
  assert.equal(isUnderc0deBirthday(new Date("2027-01-06T03:00:00Z")), false);
  assert.equal(isUnderc0deBirthday(new Date("2027-05-01T13:00:00Z")), false);
});

test("push del cumpleaños: 16 años en 2027, a todos, una vez por año", () => {
  assert.equal(underc0deAge(2027), 16);
  const p = buildUnderc0deBirthdayPush(2027);
  assert.deepEqual(p.audience, { kind: "all" });
  assert.equal(p.type, "generic");
  assert.equal(p.source, "auto");
  assert.equal(p.dedupeKey, "underc0de-birthday-2027");
  assert.match(p.title, /Feliz cumpleaños, Underc0de/);
  assert.match(p.body, /cumple 16 años/);
  assert.match(buildUnderc0deBirthdayPush(2028).body, /cumple 17 años/);
});
