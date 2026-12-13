import { test } from "node:test";
import assert from "node:assert/strict";
import {
  argentinaToday,
  birthdayParts,
  birthdayPushText,
  buildFriendBirthdayPush,
  isBirthdayToday,
  planFriendBirthdayPushes,
} from "./birthdays.js";

test("birthdayParts: día y mes sin año, tolerando cómo se guardó la medianoche", () => {
  assert.deepEqual(birthdayParts("1990-03-14"), { day: 14, month: 3 });
  assert.deepEqual(birthdayParts(new Date("1990-03-14T00:00:00Z")), { day: 14, month: 3 });
  assert.deepEqual(birthdayParts(new Date("1990-03-14T03:00:00Z")), { day: 14, month: 3 }); // medianoche ART
  assert.deepEqual(birthdayParts(new Date("1990-03-13T22:00:00Z")), { day: 14, month: 3 }); // medianoche UTC+2
  assert.deepEqual(birthdayParts("1990-12-31T03:00:00.000Z"), { day: 31, month: 12 });
  assert.equal(birthdayParts(null), null);
  assert.equal(birthdayParts(""), null);
  assert.equal(birthdayParts("no es fecha"), null);
  assert.equal(birthdayParts("1990-13-40"), null);
  assert.equal("year" in (birthdayParts("1990-03-14") as object), false);
});

test("isBirthdayToday y argentinaToday (UTC-3); el 29/2 se festeja el 28/2 en años no bisiestos", () => {
  // 02:00Z del 15/3 = 23:00 del 14/3 en Argentina.
  const today = argentinaToday(new Date("2027-03-15T02:00:00Z"));
  assert.deepEqual(today, { day: 14, month: 3, year: 2027, iso: "2027-03-14" });
  assert.equal(isBirthdayToday({ day: 14, month: 3 }, today), true);
  assert.equal(isBirthdayToday({ day: 15, month: 3 }, today), false);
  assert.equal(isBirthdayToday(null, today), false);
  assert.equal(isBirthdayToday({ day: 29, month: 2 }, { day: 28, month: 2, year: 2027 }), true);
  assert.equal(isBirthdayToday({ day: 29, month: 2 }, { day: 28, month: 2, year: 2028 }), false);
  assert.equal(isBirthdayToday({ day: 29, month: 2 }, { day: 29, month: 2, year: 2028 }), true);
});

test("texto de la push: uno o varios amigos", () => {
  assert.deepEqual(birthdayPushText([{ userId: 1, displayName: "Santino Ruiz" }]), {
    title: "Hoy cumple Santino Ruiz 🎂",
    body: "Mandale un saludo",
  });
  assert.deepEqual(
    birthdayPushText([
      { userId: 1, displayName: "Ana" },
      { userId: 2, displayName: "Beto" },
      { userId: 3, displayName: "Caro" },
    ]),
    { title: "Hoy cumplen Ana y 2 más 🎂", body: "Mandales un saludo" },
  );
});

test("buildFriendBirthdayPush: friend_birthday con userId del amigo y dedupeKey estable", () => {
  const friends = [
    { userId: 9, displayName: "Zoe" },
    { userId: 4, displayName: "Ana" },
  ];
  const req = buildFriendBirthdayPush(7, friends, "2027-03-14");
  assert.equal(req.type, "friend_birthday");
  assert.equal(req.title, "Hoy cumplen Ana y 1 más 🎂");
  assert.deepEqual(req.pushData, { userId: "4" });
  assert.deepEqual(req.audience, { kind: "users", userIds: [7] });
  assert.equal(req.dedupeKey, buildFriendBirthdayPush(7, [...friends].reverse(), "2027-03-14").dedupeKey);
  assert.ok(!JSON.stringify(req).includes("1990"));
});

test("planFriendBirthdayPushes: agrupa por destinatario y no repite (usuario, amigo, año)", () => {
  const plan = planFriendBirthdayPushes({
    friendships: [
      { a: 1, b: 2 },
      { a: 3, b: 1 },
      { a: 2, b: 3 },
      { a: 4, b: 2 },
      { a: 5, b: 2 },
    ],
    birthdayUserIds: new Set([2, 3]),
    names: new Map([
      [1, "Uno"],
      [2, "Dos"],
      [3, "Tres"],
      [4, "Cuatro"],
    ]),
    alreadySent: new Set(["4:2"]),
    activeUserIds: new Set([1, 2, 3, 4]),
  });
  assert.deepEqual(plan.get(1), [
    { userId: 2, displayName: "Dos" },
    { userId: 3, displayName: "Tres" },
  ]);
  // 2 y 3 cumplen los dos y son amigos entre sí: cada uno recibe el del otro.
  assert.deepEqual(plan.get(2), [{ userId: 3, displayName: "Tres" }]);
  assert.deepEqual(plan.get(3), [{ userId: 2, displayName: "Dos" }]);
  assert.equal(plan.has(4), false); // ya avisado este año
  assert.equal(plan.has(5), false); // inactivo
});
