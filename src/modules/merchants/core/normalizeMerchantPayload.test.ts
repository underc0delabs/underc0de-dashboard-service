import test from "node:test";
import assert from "node:assert/strict";
import { normalizeMerchantPayload } from "./normalizeMerchantPayload.js";

test("email vacío se guarda como null (isEmail rechaza \"\")", () => {
  assert.equal(normalizeMerchantPayload({ name: "x", email: "" }).email, null);
  assert.equal(normalizeMerchantPayload({ name: "x", email: "   " }).email, null);
});

test("email con espacios se recorta y sin email no se agrega la clave", () => {
  assert.equal(normalizeMerchantPayload({ email: " a@b.com " }).email, "a@b.com");
  assert.equal("email" in normalizeMerchantPayload({ name: "x" }), false);
});

test("categoría vacía sigue normalizándose a null", () => {
  assert.equal(normalizeMerchantPayload({ category: "" }).category, null);
});
