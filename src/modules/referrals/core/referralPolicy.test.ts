import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateReferral,
  generateReferralCode,
  MAX_INVITEE_ACCOUNT_AGE_MS,
  normalizeReferralCode,
  REFERRAL_CODE_ALPHABET,
  REFERRAL_CODE_LENGTH,
} from "./referralPolicy.js";

const now = Date.parse("2026-12-08T12:00:00Z");
const ok = {
  code: "ABCD2345",
  inviter: { id: 1, status: true },
  invitee: { id: 2, createdAt: new Date(now - 1000) },
  inviteeAlreadyReferred: false,
  nowMs: now,
};

test("generateReferralCode usa el alfabeto sin caracteres ambiguos", () => {
  const code = generateReferralCode();
  assert.equal(code.length, REFERRAL_CODE_LENGTH);
  for (const ch of code) assert.ok(REFERRAL_CODE_ALPHABET.includes(ch));
  assert.equal(generateReferralCode(() => 0), "AAAAAAAA");
});

test("normalizeReferralCode limpia espacios/guiones y pasa a mayúsculas", () => {
  assert.equal(normalizeReferralCode(" abcd-2345 "), "ABCD2345");
  assert.equal(normalizeReferralCode("abc"), null);
  assert.equal(normalizeReferralCode("<script>"), null);
  assert.equal(normalizeReferralCode(undefined), null);
  assert.equal(normalizeReferralCode(12345678), null);
});

test("evaluateReferral acepta un alta nueva con código válido", () => {
  assert.deepEqual(evaluateReferral(ok), { ok: true });
});

test("evaluateReferral rechaza los casos de abuso", () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ code: null }, "invalid_code"],
    [{ inviter: null }, "unknown_code"],
    [{ inviter: { id: 2, status: true } }, "self_referral"],
    [{ inviter: { id: 1, status: false } }, "inviter_inactive"],
    [{ inviteeAlreadyReferred: true }, "already_referred"],
    [
      { invitee: { id: 2, createdAt: new Date(now - MAX_INVITEE_ACCOUNT_AGE_MS - 1) } },
      "invitee_not_new",
    ],
    [{ invitee: { id: 2, createdAt: null } }, "invitee_not_new"],
  ];
  for (const [override, reason] of cases) {
    assert.deepEqual(
      evaluateReferral({ ...ok, ...override } as any),
      { ok: false, reason },
      reason,
    );
  }
});
