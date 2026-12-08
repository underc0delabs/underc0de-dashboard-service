import assert from "node:assert/strict";
import test from "node:test";
import { isProfileComplete } from "./isProfileComplete.js";

const complete = {
  name: "Ada",
  lastname: "Lovelace",
  phone: "1155555555",
  birthday: new Date("1990-01-01T00:00:00Z"),
  country: "Argentina",
  province: "Buenos Aires",
};

test("isProfileComplete es true con todos los campos", () => {
  assert.equal(isProfileComplete(complete), true);
  assert.equal(
    isProfileComplete({ ...complete, birthday: "1990-01-01T00:00:00.000Z" }),
    true,
  );
});

test("isProfileComplete es false si falta cualquier campo o es solo espacios", () => {
  for (const field of Object.keys(complete)) {
    assert.equal(isProfileComplete({ ...complete, [field]: null }), false, field);
    assert.equal(isProfileComplete({ ...complete, [field]: "   " }), false, field);
  }
});

test("isProfileComplete es false con fecha inválida o usuario nulo", () => {
  assert.equal(isProfileComplete({ ...complete, birthday: "no-es-fecha" }), false);
  assert.equal(isProfileComplete({ ...complete, birthday: new Date("x") }), false);
  assert.equal(isProfileComplete(null), false);
  assert.equal(isProfileComplete(undefined), false);
});
