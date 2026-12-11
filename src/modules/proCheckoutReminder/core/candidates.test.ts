import test from "node:test";
import assert from "node:assert/strict";
import {
  DAY_MS,
  HOUR_MS,
  REMINDER_HARD_CAP,
  selectReminderCandidates,
  type ReminderUserInfo,
} from "./candidates.js";
import { RunProCheckoutReminderAction, type ProCheckoutReminderStore } from "./RunProCheckoutReminderAction.js";

const NOW = new Date("2026-12-11T22:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const okUser = (over: Partial<ReminderUserInfo> = {}): ReminderUserInfo => ({
  active: true,
  vip: false,
  hasPushToken: true,
  preferences: null,
  ...over,
});

test("candidato: PENDING de 24 h a 7 días, no PRO, con token y sin recordatorio reciente", () => {
  const sel = selectReminderCandidates({
    now: NOW,
    pendings: [{ userId: 1, planId: 10, createdAt: ago(2 * DAY_MS) }],
    users: new Map([[1, okUser()]]),
    lastReminderAt: new Map(),
  });
  assert.deepEqual(sel.candidates.map((c) => [c.userId, c.planId]), [[1, 10]]);
  assert.equal(sel.eligible, 1);
});

test("ventana: menos de 24 h o más de 7 días no; se usa el PENDING más reciente", () => {
  const sel = selectReminderCandidates({
    now: NOW,
    pendings: [
      { userId: 1, planId: 10, createdAt: ago(23 * HOUR_MS) },
      { userId: 2, planId: 20, createdAt: ago(8 * DAY_MS) },
      // Usuario 3: uno viejo y otro reintento de hace 2 h -> está en eso, no se lo molesta.
      { userId: 3, planId: 30, createdAt: ago(3 * DAY_MS) },
      { userId: 3, planId: 31, createdAt: ago(2 * HOUR_MS) },
      // Usuario 4: dos dentro de la ventana -> el más nuevo.
      { userId: 4, planId: 40, createdAt: ago(5 * DAY_MS) },
      { userId: 4, planId: 41, createdAt: ago(2 * DAY_MS) },
    ],
    users: new Map([1, 2, 3, 4].map((id) => [id, okUser()])),
    lastReminderAt: new Map(),
  });
  assert.deepEqual(sel.candidates.map((c) => c.planId), [41]);
  assert.equal(sel.skipped.recent_checkout, 2);
  assert.equal(sel.skipped.too_old, 1);
});

test("excluye PRO, inactivos, sin token, sin usuario, Empresa Amiga y quien apagó beneficios", () => {
  const p = (userId: number, planKind: string | null = null) => ({
    userId,
    planId: userId * 10,
    createdAt: ago(2 * DAY_MS),
    planKind,
  });
  const sel = selectReminderCandidates({
    now: NOW,
    pendings: [p(1), p(2), p(3), p(4), p(5, "empresa_amiga"), p(6), p(7, "pro")],
    users: new Map([
      [1, okUser({ vip: true })],
      [2, okUser({ active: false })],
      [3, okUser({ hasPushToken: false })],
      [5, okUser()],
      [6, okUser({ preferences: { benefits: false } })],
      [7, okUser({ preferences: { raffles: false } })],
    ]),
    lastReminderAt: new Map(),
  });
  assert.deepEqual(sel.candidates.map((c) => c.userId), [7]);
  assert.deepEqual(sel.skipped, {
    already_pro: 1,
    inactive_user: 1,
    no_push_token: 1,
    unknown_user: 1,
    not_pro_plan: 1,
    opted_out: 1,
  });
});

test("máximo 1 cada 30 días por usuario", () => {
  const sel = selectReminderCandidates({
    now: NOW,
    pendings: [
      { userId: 1, planId: 10, createdAt: ago(2 * DAY_MS) },
      { userId: 2, planId: 20, createdAt: ago(2 * DAY_MS) },
    ],
    users: new Map([[1, okUser()], [2, okUser()]]),
    lastReminderAt: new Map([
      [1, ago(29 * DAY_MS)],
      [2, ago(31 * DAY_MS)],
    ]),
  });
  assert.deepEqual(sel.candidates.map((c) => c.userId), [2]);
  assert.equal(sel.skipped.cooldown, 1);
});

test("tope duro: nunca más de 200, aunque pidan más", () => {
  const pendings = Array.from({ length: 250 }, (_, i) => ({
    userId: i + 1,
    planId: i + 1,
    createdAt: ago(2 * DAY_MS + i * 1000),
  }));
  const users = new Map(pendings.map((p) => [p.userId, okUser()]));
  const sel = selectReminderCandidates({ now: NOW, pendings, users, lastReminderAt: new Map(), maxSends: 10_000 });
  assert.equal(sel.candidates.length, REMINDER_HARD_CAP);
  assert.equal(sel.eligible, 250);
  assert.equal(sel.skipped.over_cap, 50);
  // Más viejos primero.
  assert.equal(sel.candidates[0].userId, 250);
});

const memoryStore = (pendingUsers: number[]) => {
  const reminders: Array<{ id: number; userId: number; planId: number; sentAt: Date; outcome: string }> = [];
  const store: ProCheckoutReminderStore = {
    async listPendingCheckouts() {
      return pendingUsers.map((u) => ({ userId: u, planId: u * 10, createdAt: ago(2 * DAY_MS), planKind: null }));
    },
    async lastReminderAt(ids) {
      const m = new Map<number, Date>();
      for (const r of reminders) if (ids.includes(r.userId)) m.set(r.userId, r.sentAt);
      return m;
    },
    async loadUsers(ids) {
      return new Map(ids.map((id) => [id, okUser()]));
    },
    async claim(userId, planId, now, cooldownSince) {
      if (reminders.some((r) => r.planId === planId)) return null;
      if (reminders.some((r) => r.userId === userId && r.sentAt >= cooldownSince)) return null;
      const id = reminders.length + 1;
      reminders.push({ id, userId, planId, sentAt: now, outcome: "claimed" });
      return id;
    },
    async finish(id, outcome) {
      const r = reminders.find((x) => x.id === id);
      if (r) r.outcome = outcome;
    },
    async conversion() {
      return { reminded: reminders.length, converted: 0 };
    },
  };
  return { store, reminders };
};

const fakeDispatcher = () => {
  const calls: any[] = [];
  return {
    calls,
    dispatcher: {
      async dispatch(req: any) {
        calls.push(req);
        return {
          campaignId: calls.length,
          status: "sent",
          recipientCount: 1,
          pushSentCount: 1,
          pushFailedCount: 0,
          invalidTokensRemoved: 0,
        } as any;
      },
    },
  };
};

const quiet = { info() {}, warn() {}, error() {} };

test("dry-run: cuenta candidatos y no envía ni registra nada", async () => {
  const { store, reminders } = memoryStore([1, 2, 3]);
  const { dispatcher, calls } = fakeDispatcher();
  const res = await RunProCheckoutReminderAction(store, dispatcher, quiet).execute({ dryRun: true, now: NOW });
  assert.equal(res.candidates, 3);
  assert.equal(res.sent, 0);
  assert.equal(calls.length, 0);
  assert.equal(reminders.length, 0);
});

test("envío idempotente: correr dos veces manda un solo push por usuario", async () => {
  const { store, reminders } = memoryStore([1, 2]);
  const { dispatcher, calls } = fakeDispatcher();
  const action = RunProCheckoutReminderAction(store, dispatcher, quiet);
  const first = await action.execute({ now: NOW });
  const second = await action.execute({ now: new Date(NOW.getTime() + HOUR_MS) });
  assert.equal(first.sent, 2);
  assert.equal(second.sent, 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(reminders.map((r) => r.outcome), ["sent", "sent"]);
  const req = calls[0];
  assert.equal(req.type, "pro_checkout_reminder");
  assert.deepEqual(req.audience, { kind: "users", userIds: [1] });
  assert.equal(req.dedupeKey, "pro_checkout_reminder:10");
  assert.equal(req.source, "auto");
});

test("dos procesos a la vez: el claim deja pasar uno solo", async () => {
  const { store } = memoryStore([1]);
  const { dispatcher, calls } = fakeDispatcher();
  const a = RunProCheckoutReminderAction(store, dispatcher, quiet);
  const b = RunProCheckoutReminderAction(store, dispatcher, quiet);
  const [ra, rb] = await Promise.all([a.execute({ now: NOW }), b.execute({ now: NOW })]);
  assert.equal(calls.length, 1);
  assert.equal(ra.sent + rb.sent, 1);
  assert.equal(ra.alreadyClaimed + rb.alreadyClaimed, 1);
});
