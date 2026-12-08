import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import test from "node:test";
import {
  computeParticipantEntries,
  DEFAULT_RAFFLE_BONUS_CONFIG,
  describeBonusRules,
  normalizeEntries,
  parseRaffleBonusConfig,
  pickWeightedUserId,
  totalEntries,
} from "./raffleEntries.js";

const cfg = DEFAULT_RAFFLE_BONUS_CONFIG;

test("computeParticipantEntries: solo base", () => {
  const r = computeParticipantEntries(
    { profileComplete: false, isPro: false, referralEntries: 0 },
    cfg,
  );
  assert.equal(r.total, 1);
  assert.deepEqual(r.breakdown, [{ reason: "base", entries: 1 }]);
});

test("computeParticipantEntries: suma perfil, PRO y referidos", () => {
  const r = computeParticipantEntries(
    { profileComplete: true, isPro: true, referralEntries: 2 },
    cfg,
  );
  assert.equal(r.total, 5);
  assert.deepEqual(
    r.breakdown.map(b => b.reason),
    ["base", "profile_complete", "pro", "referral"],
  );
});

test("computeParticipantEntries: los referidos tienen tope por sorteo", () => {
  const r = computeParticipantEntries(
    { profileComplete: false, isPro: false, referralEntries: 50 },
    { ...cfg, referralMaxEntriesPerRaffle: 3 },
  );
  assert.equal(r.total, 4);
});

test("computeParticipantEntries: referidos negativos o NaN no restan", () => {
  for (const referralEntries of [-3, Number.NaN, Number.POSITIVE_INFINITY]) {
    const r = computeParticipantEntries(
      { profileComplete: false, isPro: false, referralEntries },
      cfg,
    );
    assert.equal(r.total, 1);
  }
});

test("computeParticipantEntries: bonus en 0 se desactivan", () => {
  const r = computeParticipantEntries(
    { profileComplete: true, isPro: true, referralEntries: 3 },
    { ...cfg, profileCompleteEntries: 0, proEntries: 0, referralMaxEntriesPerRaffle: 0 },
  );
  assert.equal(r.total, 1);
});

test("parseRaffleBonusConfig: defaults, valores válidos e inválidos", () => {
  assert.deepEqual(parseRaffleBonusConfig({}), DEFAULT_RAFFLE_BONUS_CONFIG);
  const parsed = parseRaffleBonusConfig({
    RAFFLE_BONUS_PROFILE_COMPLETE: "2",
    RAFFLE_BONUS_PRO: "0",
    REFERRAL_BONUS_INVITER: "abc",
    REFERRAL_BONUS_INVITEE: "-1",
    REFERRAL_BONUS_MAX_PER_RAFFLE: "1000",
    REFERRAL_BONUS_RAFFLE_STATUSES: "published, closed ,PUBLISHED",
  });
  assert.equal(parsed.profileCompleteEntries, 2);
  assert.equal(parsed.proEntries, 0);
  assert.equal(parsed.referralInviterEntries, 1);
  assert.equal(parsed.referralInviteeEntries, 1);
  assert.equal(parsed.referralMaxEntriesPerRaffle, 100);
  assert.deepEqual(parsed.referralRaffleStatuses, ["published"]);
});

test("describeBonusRules marca lo logrado y el avance de referidos", () => {
  const rules = describeBonusRules(
    { profileComplete: true, isPro: false, referralEntries: 7 },
    cfg,
  );
  assert.deepEqual(rules, [
    { reason: "profile_complete", entries: 1, achieved: true },
    { reason: "pro", entries: 1, achieved: false },
    { reason: "referral", entries: 1, achieved: true, current: 5, max: 5 },
  ]);
});

test("normalizeEntries: nunca menos de 1 y enteros", () => {
  assert.equal(normalizeEntries(0), 1);
  assert.equal(normalizeEntries(-5), 1);
  assert.equal(normalizeEntries("x"), 1);
  assert.equal(normalizeEntries(3.9), 3);
});

test("pickWeightedUserId: cada ticket cae en el participante correcto", () => {
  const pool = [
    { userId: 10, entries: 1 },
    { userId: 20, entries: 3 },
    { userId: 30, entries: 2 },
  ];
  assert.equal(totalEntries(pool), 6);
  const expected = [10, 20, 20, 20, 30, 30];
  expected.forEach((winner, ticket) => {
    assert.equal(pickWeightedUserId(pool, () => ticket), winner);
  });
});

test("pickWeightedUserId: participante con entradas inválidas cuenta como 1", () => {
  const pool = [
    { userId: 1, entries: 0 },
    { userId: 2, entries: Number.NaN },
  ];
  assert.equal(totalEntries(pool), 2);
  assert.equal(pickWeightedUserId(pool, () => 0), 1);
  assert.equal(pickWeightedUserId(pool, () => 1), 2);
});

test("pickWeightedUserId: un solo participante siempre gana", () => {
  assert.equal(pickWeightedUserId([{ userId: 7, entries: 4 }], randomInt), 7);
});

test("pickWeightedUserId: pool vacío o ticket fuera de rango tira error", () => {
  assert.throws(() => pickWeightedUserId([], randomInt));
  assert.throws(() => pickWeightedUserId([{ userId: 1, entries: 1 }], () => 1));
  assert.throws(() => pickWeightedUserId([{ userId: 1, entries: 1 }], () => -1));
});

test("pickWeightedUserId: la frecuencia respeta la ponderación", () => {
  const pool = [
    { userId: 1, entries: 1 },
    { userId: 2, entries: 3 },
  ];
  const wins = { 1: 0, 2: 0 } as Record<number, number>;
  const runs = 20000;
  for (let i = 0; i < runs; i += 1) {
    wins[pickWeightedUserId(pool, randomInt)] += 1;
  }
  const ratio = wins[2]! / runs;
  assert.ok(ratio > 0.72 && ratio < 0.78, `ratio ${ratio}`);
});
