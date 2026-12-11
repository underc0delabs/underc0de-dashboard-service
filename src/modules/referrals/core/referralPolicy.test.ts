import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MAX_REFERRALS_PER_INVITER_PER_DAY,
  getMaxReferralsPerInviterPerDay,
  isWithinInviteeWindow,
  normalizeReferralChannel,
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

test("normalizeReferralChannel acepta solo la lista cerrada", () => {
  assert.equal(normalizeReferralChannel("credential"), "credential");
  assert.equal(normalizeReferralChannel(" BADGE "), "badge");
  assert.equal(normalizeReferralChannel("level"), "level");
  assert.equal(normalizeReferralChannel("profile"), "profile");
  assert.equal(normalizeReferralChannel("whatsapp"), null);
  assert.equal(normalizeReferralChannel("<script>"), null);
  assert.equal(normalizeReferralChannel(undefined), null);
  assert.equal(normalizeReferralChannel(["badge"]), null);
});

test("evaluateReferral aplica el tope diario por invitador", () => {
  assert.deepEqual(
    evaluateReferral({ ...ok, inviterReferralsLastDay: 9, maxReferralsPerDay: 10 }),
    { ok: true },
  );
  assert.deepEqual(
    evaluateReferral({ ...ok, inviterReferralsLastDay: 10, maxReferralsPerDay: 10 }),
    { ok: false, reason: "inviter_daily_limit" },
  );
  // El auto-referido se informa como tal aunque el tope esté lleno.
  assert.deepEqual(
    evaluateReferral({
      ...ok,
      inviter: { id: 2, status: true },
      inviterReferralsLastDay: 99,
    }),
    { ok: false, reason: "self_referral" },
  );
});

test("getMaxReferralsPerInviterPerDay lee el entorno con límites", () => {
  assert.equal(getMaxReferralsPerInviterPerDay({}), DEFAULT_MAX_REFERRALS_PER_INVITER_PER_DAY);
  assert.equal(getMaxReferralsPerInviterPerDay({ REFERRAL_MAX_PER_INVITER_PER_DAY: "3" }), 3);
  assert.equal(getMaxReferralsPerInviterPerDay({ REFERRAL_MAX_PER_INVITER_PER_DAY: "-1" }), 10);
  assert.equal(getMaxReferralsPerInviterPerDay({ REFERRAL_MAX_PER_INVITER_PER_DAY: "abc" }), 10);
});

test("isWithinInviteeWindow: 24 h y sin fechas futuras", () => {
  assert.equal(isWithinInviteeWindow(new Date(now - 1000), now), true);
  assert.equal(isWithinInviteeWindow(new Date(now - MAX_INVITEE_ACCOUNT_AGE_MS - 1), now), false);
  assert.equal(isWithinInviteeWindow(new Date(now + 86_400_000), now), false);
  assert.equal(isWithinInviteeWindow(null, now), false);
  assert.equal(isWithinInviteeWindow("no-es-fecha", now), false);
});
