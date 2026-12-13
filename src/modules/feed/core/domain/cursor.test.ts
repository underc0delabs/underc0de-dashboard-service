import test from "node:test";
import assert from "node:assert/strict";
import { decodeCursor, encodeCursor, paginate, parseLimit } from "./cursor.js";

const invalid = (fn: () => unknown) => assert.throws(fn, (e: any) => e.code === "UC-FEED-003" && e.status === 400);

test("el cursor ida y vuelta conserva createdAt (ms) e id", () => {
  const c = { createdAt: new Date("2026-12-13T12:00:00.123Z"), id: 42 };
  const decoded = decodeCursor(encodeCursor(c));
  assert.equal(decoded?.createdAt.toISOString(), "2026-12-13T12:00:00.123Z");
  assert.equal(decoded?.id, 42);
  assert.equal(decodeCursor(undefined), null);
  assert.equal(decodeCursor(""), null);
});

test("cursores manipulados o basura se rechazan", () => {
  invalid(() => decodeCursor("no válido!"));
  invalid(() => decodeCursor(["a"]));
  invalid(() => decodeCursor(Buffer.from('{"t":"x","i":1}').toString("base64url")));
  invalid(() => decodeCursor(Buffer.from('{"t":1,"i":-1}').toString("base64url")));
  invalid(() => decodeCursor(Buffer.from('{"t":1,"i":1.5}').toString("base64url")));
  invalid(() => decodeCursor(Buffer.from("[]").toString("base64url")));
  invalid(() => decodeCursor("a".repeat(101)));
});

test("limit: default 20, máximo 30, solo enteros positivos", () => {
  assert.equal(parseLimit(undefined), 20);
  assert.equal(parseLimit("5"), 5);
  assert.equal(parseLimit("500"), 30);
  invalid(() => parseLimit("0"));
  invalid(() => parseLimit("-1"));
  invalid(() => parseLimit("1e2"));
});

test("paginate: con una fila de más hay nextCursor apuntando a la última de la página", () => {
  const rows = [3, 2, 1].map((id) => ({ id, createdAt: new Date(id * 1000) }));
  const { page, nextCursor } = paginate(rows, 2);
  assert.deepEqual(page.map((r) => r.id), [3, 2]);
  assert.equal(decodeCursor(nextCursor)?.id, 2);
  assert.equal(paginate(rows, 3).nextCursor, null);
});
