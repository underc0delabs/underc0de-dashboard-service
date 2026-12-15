import test from "node:test";
import assert from "node:assert/strict";
import { FCM_BATCH_SIZE, NotificationDispatcher } from "./NotificationDispatcher.js";
import { createFakeMessenger, createMemoryStore, silentLogger } from "./testDoubles.js";

const user = (userId: number, extra: Record<string, unknown> = {}) => ({
  userId,
  fcmToken: `tok-${userId}`,
  preferences: null,
  ...extra,
});

test("crea la bandeja y manda push con data {type, targetId, notificationId} en string", async () => {
  const { store, inbox, campaigns } = createMemoryStore([user(1), user(2, { fcmToken: null })]);
  const { messenger, batches } = createFakeMessenger();
  const result = await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "raffle_new",
    title: " Nuevo sorteo ",
    body: "Participá",
    targetId: "abc",
    audience: { kind: "all" },
    source: "auto",
  });

  assert.equal(inbox.length, 2, "el usuario sin token también recibe en la bandeja");
  assert.equal(batches.length, 1);
  const [msg] = batches[0];
  assert.deepEqual(msg.notification, { title: "Nuevo sorteo", body: "Participá" });
  const inboxId = inbox.find((i) => i.userId === 1)!.id;
  assert.deepEqual(msg.data, { type: "raffle_new", targetId: "abc", notificationId: String(inboxId) });
  for (const v of Object.values(msg.data)) assert.equal(typeof v, "string");
  assert.equal(result.status, "sent");
  assert.equal(result.recipientCount, 2);
  assert.equal(result.pushSentCount, 1);
  assert.equal(campaigns[0].stats?.status, "sent");
});

test("targetId ausente viaja como string vacío", async () => {
  const { store } = createMemoryStore([user(1)]);
  const { messenger, batches } = createFakeMessenger();
  await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "Hola", body: "Mundo", audience: { kind: "all" }, source: "manual",
  });
  assert.equal(batches[0][0].data.targetId, "");
});

test("respeta preferencias: quien apagó sorteos no recibe raffle_*, pero sí generic", async () => {
  const users = [user(1), user(2, { preferences: { raffles: false } })];
  const { store, inbox } = createMemoryStore(users);
  const { messenger, batches } = createFakeMessenger();
  const dispatcher = NotificationDispatcher(store, messenger, silentLogger);

  const r1 = await dispatcher.dispatch({
    type: "raffle_closing", title: "t", body: "b", targetId: "r1", audience: { kind: "all" }, source: "auto",
  });
  assert.equal(r1.recipientCount, 1);
  assert.deepEqual(batches[0].map((m) => m.token), ["tok-1"]);

  const r2 = await dispatcher.dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "all" }, source: "manual",
  });
  assert.equal(r2.recipientCount, 2);
  assert.equal(inbox.filter((i) => i.userId === 2).length, 1);
});

test("audiencias pro, free y userIds", async () => {
  const users = [user(1, { pro: true }), user(2), user(3)];
  const { store } = createMemoryStore(users);
  const { messenger } = createFakeMessenger();
  const d = NotificationDispatcher(store, messenger, silentLogger);
  const base = { type: "generic" as const, title: "t", body: "b", source: "manual" as const };
  assert.equal((await d.dispatch({ ...base, audience: { kind: "pro" } })).recipientCount, 1);
  assert.equal((await d.dispatch({ ...base, audience: { kind: "free" } })).recipientCount, 2);
  assert.equal((await d.dispatch({ ...base, audience: { kind: "users", userIds: [3, 99] } })).recipientCount, 1);
});

test("deduplicación: la misma dedupeKey no se envía dos veces", async () => {
  const { store, inbox } = createMemoryStore([user(1)]);
  const { messenger, batches } = createFakeMessenger();
  const d = NotificationDispatcher(store, messenger, silentLogger);
  const req = {
    type: "raffle_closing" as const, title: "t", body: "b", targetId: "r1",
    audience: { kind: "all" as const }, source: "auto" as const, dedupeKey: "raffle_closing:r1",
  };
  const first = await d.dispatch(req);
  const second = await d.dispatch(req);
  assert.equal(first.skipped, undefined);
  assert.equal(second.skipped, "duplicate");
  assert.equal(inbox.length, 1);
  assert.equal(batches.length, 1);
});

test("lotes de 500 para FCM", async () => {
  const users = Array.from({ length: 1201 }, (_, i) => user(i + 1));
  const { store } = createMemoryStore(users);
  const { messenger, batches } = createFakeMessenger();
  const result = await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "all" }, source: "manual",
  });
  assert.deepEqual(batches.map((b) => b.length), [FCM_BATCH_SIZE, FCM_BATCH_SIZE, 201]);
  assert.equal(result.pushSentCount, 1201);
});

test("un token compartido por dos cuentas se envía una sola vez", async () => {
  const { store, inbox } = createMemoryStore([user(1, { fcmToken: "same" }), user(2, { fcmToken: "same" })]);
  const { messenger, batches } = createFakeMessenger();
  await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "all" }, source: "manual",
  });
  assert.equal(inbox.length, 2);
  assert.equal(batches[0].length, 1);
});

test("limpia solo tokens no registrados o inválidos", async () => {
  const { store, tokens } = createMemoryStore([user(1), user(2), user(3), user(4)]);
  const { messenger } = createFakeMessenger({
    "tok-1": "messaging/registration-token-not-registered",
    "tok-2": "messaging/invalid-registration-token",
    "tok-3": "messaging/server-unavailable",
  });
  const result = await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "all" }, source: "manual",
  });
  assert.equal(tokens.get(1), null);
  assert.equal(tokens.get(2), null);
  assert.equal(tokens.get(3), "tok-3", "un error transitorio no borra el token");
  assert.equal(tokens.get(4), "tok-4");
  assert.equal(result.invalidTokensRemoved, 2);
  assert.equal(result.pushSentCount, 1);
  assert.equal(result.pushFailedCount, 3);
  assert.equal(result.status, "partial");
});

test("sin Firebase inicializado guarda la bandeja y no envía push", async () => {
  const { store, inbox } = createMemoryStore([user(1)]);
  const { messenger, batches } = createFakeMessenger({}, false);
  const result = await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "all" }, source: "manual",
  });
  assert.equal(inbox.length, 1);
  assert.equal(batches.length, 0);
  assert.equal(result.status, "inbox_only");
});

test("si falla un lote de FCM se cuentan los fallidos y sigue con el resto", async () => {
  const users = Array.from({ length: 600 }, (_, i) => user(i + 1));
  const { store } = createMemoryStore(users);
  let calls = 0;
  const messenger = {
    isAvailable: () => true,
    async sendEach(messages: unknown[]) {
      calls += 1;
      if (calls === 1) throw new Error("timeout");
      return messages.map(() => ({ success: true }));
    },
  };
  const result = await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "all" }, source: "manual",
  });
  assert.equal(result.pushFailedCount, 500);
  assert.equal(result.pushSentCount, 100);
  assert.equal(result.status, "partial");
});

test("sin destinatarios queda no_recipients", async () => {
  const { store } = createMemoryStore([]);
  const { messenger } = createFakeMessenger();
  const result = await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "pro" }, source: "manual",
  });
  assert.equal(result.status, "no_recipients");
});

test("manda a todos los dispositivos del usuario, sin repetir el último token", async () => {
  const { store } = createMemoryStore([
    { ...user(1), extraTokens: ["tok-1", "tok-1-tablet", "tok-1-iphone"] },
  ]);
  const { messenger, batches } = createFakeMessenger();
  const result = await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "all" }, source: "manual",
  });
  assert.deepEqual(batches[0].map((m) => m.token).sort(), ["tok-1", "tok-1-iphone", "tok-1-tablet"]);
  assert.equal(result.pushSentCount, 3);
  assert.equal(new Set(batches[0].map((m) => m.data.notificationId)).size, 1);
});

test("no manda a valores que no son tokens de FCM (p. ej. un JWT guardado por error)", async () => {
  const { store, inbox } = createMemoryStore([user(1, { fcmToken: "eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl" })]);
  const { messenger, batches } = createFakeMessenger();
  const result = await NotificationDispatcher(store, messenger, silentLogger).dispatch({
    type: "generic", title: "t", body: "b", audience: { kind: "all" }, source: "manual",
  });
  assert.equal(inbox.length, 1);
  assert.equal(batches.length, 0);
  assert.equal(result.status, "inbox_only");
});
