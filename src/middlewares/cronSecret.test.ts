import test from "node:test";
import assert from "node:assert/strict";
import { cronSecretMatches } from "./cronSecret.js";

test("cronSecretMatches: igual coincide; distinto, vacío o sin secreto configurado no", () => {
  assert.equal(cronSecretMatches("s3cret", "s3cret"), true);
  assert.equal(cronSecretMatches(" s3cret ", "s3cret"), true);
  assert.equal(cronSecretMatches("s3creT", "s3cret"), false);
  assert.equal(cronSecretMatches("s3cret-largo", "s3cret"), false);
  assert.equal(cronSecretMatches("", "s3cret"), false);
  assert.equal(cronSecretMatches(undefined, "s3cret"), false);
  assert.equal(cronSecretMatches("x", ""), false);
  assert.equal(cronSecretMatches("x", undefined), false);
});
