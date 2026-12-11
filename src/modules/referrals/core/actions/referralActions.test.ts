import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_RAFFLE_BONUS_CONFIG } from "../../../raffles/core/raffleEntries.js";
import { ReferralActions } from "./referralActions.js";

type User = { id: number; status: boolean; createdAt: Date; referralCode: string | null };

const setup = (
  opts: { users?: User[]; referred?: number[]; raffles?: string[]; recentForInviter?: number } = {},
) => {
  const users = new Map<number, User>(
    (opts.users ?? [
      { id: 1, status: true, createdAt: new Date(Date.now() - 86_400_000 * 30), referralCode: "INVITA22" },
      { id: 2, status: true, createdAt: new Date(), referralCode: null },
    ]).map(u => [u.id, u]),
  );
  const referrals: Array<{
    inviterId: number;
    inviteeId: number;
    code: string;
    channel: string | null;
    at?: number;
  }> = [];
  const referred = new Set(opts.referred ?? []);
  const granted: unknown[] = [];
  const statusesAsked: string[][] = [];
  const repo = {
    async findUserById(id: number) {
      return users.get(id) ?? null;
    },
    async findUserByReferralCode(code: string) {
      return [...users.values()].find(u => u.referralCode === code) ?? null;
    },
    async ensureReferralCode(id: number) {
      const u = users.get(id)!;
      u.referralCode ??= "NUEVO234";
      return u.referralCode;
    },
    async hasInviter(id: number) {
      return referred.has(id);
    },
    async createReferral(data: {
      inviterId: number;
      inviteeId: number;
      code: string;
      channel: string | null;
    }) {
      if (referred.has(data.inviteeId)) return null;
      referred.add(data.inviteeId);
      referrals.push(data);
      return { id: `ref-${referrals.length}` };
    },
    async countInvitees(id: number) {
      return referrals.filter(r => r.inviterId === id).length;
    },
    async countInviteesSince(id: number) {
      return referrals.filter(r => r.inviterId === id).length + (opts.recentForInviter ?? 0);
    },
    async listInvitees() {
      return [
        {
          referralId: "ref-1",
          joinedAt: new Date("2026-12-01T00:00:00Z"),
          user: { id: 2, name: "Grace", lastname: "hopper", username: "grace", avatar: null },
        },
      ];
    },
  };
  const raffles = {
    async listIdsByStatuses(statuses: string[]) {
      statusesAsked.push(statuses);
      return opts.raffles ?? ["r1", "r2"];
    },
    async grantBonusEntries(rows: unknown[]) {
      granted.push(...rows);
    },
  };
  return {
    actions: ReferralActions(repo, raffles, DEFAULT_RAFFLE_BONUS_CONFIG, 10),
    referrals,
    granted,
    statusesAsked,
  };
};

test("registerReferral vincula y premia a ambos en sorteos activos/próximos", async () => {
  const { actions, referrals, granted, statusesAsked } = setup();
  const result = await actions.registerReferral(2, " invita-22 ");
  assert.deepEqual(result, { ok: true, referralId: "ref-1", rafflesRewarded: 2 });
  assert.deepEqual(referrals, [{ inviterId: 1, inviteeId: 2, code: "INVITA22", channel: null }]);
  assert.deepEqual(statusesAsked, [["published", "draft"]]);
  assert.equal(granted.length, 4);
  assert.deepEqual(
    (granted as Array<{ userId: number; reason: string; raffleId: string }>).map(
      g => `${g.raffleId}:${g.userId}:${g.reason}`,
    ),
    [
      "r1:1:referral_inviter",
      "r1:2:referral_invitee",
      "r2:1:referral_inviter",
      "r2:2:referral_invitee",
    ],
  );
});

test("registerReferral rechaza auto-referido", async () => {
  const { actions, granted } = setup({
    users: [{ id: 2, status: true, createdAt: new Date(), referralCode: "MIOPROP2" }],
  });
  assert.deepEqual(await actions.registerReferral(2, "MIOPROP2"), {
    ok: false,
    reason: "self_referral",
  });
  assert.equal(granted.length, 0);
});

test("registerReferral: un invitador por cuenta", async () => {
  const { actions, granted } = setup({ referred: [2] });
  assert.deepEqual(await actions.registerReferral(2, "INVITA22"), {
    ok: false,
    reason: "already_referred",
  });
  assert.equal(granted.length, 0);
});

test("registerReferral: solo cuentas nuevas", async () => {
  const { actions } = setup({
    users: [
      { id: 1, status: true, createdAt: new Date(), referralCode: "INVITA22" },
      { id: 2, status: true, createdAt: new Date(Date.now() - 86_400_000 * 3), referralCode: null },
    ],
  });
  assert.deepEqual(await actions.registerReferral(2, "INVITA22"), {
    ok: false,
    reason: "invitee_not_new",
  });
});

test("registerReferral: código inválido o inexistente", async () => {
  const { actions } = setup();
  assert.deepEqual(await actions.registerReferral(2, "??"), { ok: false, reason: "invalid_code" });
  assert.deepEqual(await actions.registerReferral(2, "NOEXISTE"), { ok: false, reason: "unknown_code" });
});

test("registerReferral sin sorteos activos igual registra el vínculo", async () => {
  const { actions, granted, referrals } = setup({ raffles: [] });
  const result = await actions.registerReferral(2, "INVITA22");
  assert.equal(result.ok, true);
  assert.equal(referrals.length, 1);
  assert.equal(granted.length, 0);
});

test("getMine devuelve código, contador, invitados y premios", async () => {
  const { actions } = setup();
  await actions.registerReferral(2, "INVITA22");
  const mine = await actions.getMine(1);
  assert.equal(mine.code, "INVITA22");
  assert.equal(mine.inviteCount, 1);
  assert.equal(mine.invitees[0]!.displayName, "Grace H.");
  assert.deepEqual(mine.rewards, { inviterEntries: 1, inviteeEntries: 1, maxEntriesPerRaffle: 5 });
});

test("registerReferral guarda el canal solo si es de la lista", async () => {
  const { actions, referrals } = setup({
    users: [
      { id: 1, status: true, createdAt: new Date(Date.now() - 86_400_000 * 30), referralCode: "INVITA22" },
      { id: 2, status: true, createdAt: new Date(), referralCode: null },
      { id: 3, status: true, createdAt: new Date(), referralCode: null },
    ],
  });
  await actions.registerReferral(2, "INVITA22", "Badge");
  await actions.registerReferral(3, "INVITA22", "<img src=x onerror=alert(1)>");
  assert.deepEqual(
    referrals.map(r => r.channel),
    ["badge", null],
  );
});

test("registerReferral corta con el tope diario por invitador", async () => {
  const { actions, referrals, granted } = setup({ recentForInviter: 10 });
  assert.deepEqual(await actions.registerReferral(2, "INVITA22", "credential"), {
    ok: false,
    reason: "inviter_daily_limit",
  });
  assert.equal(referrals.length, 0);
  assert.equal(granted.length, 0);
});

test("getMine: canClaim solo para cuenta nueva sin invitador", async () => {
  const { actions } = setup();
  assert.equal((await actions.getMine(2)).canClaim, true);
  assert.equal((await actions.getMine(1)).canClaim, false);
  await actions.registerReferral(2, "INVITA22");
  assert.equal((await actions.getMine(2)).canClaim, false);
});
