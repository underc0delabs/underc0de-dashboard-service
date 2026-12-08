import test from "node:test";
import assert from "node:assert/strict";
import { NotificationDispatcher } from "./NotificationDispatcher.js";
import { createFakeMessenger, createMemoryStore, silentLogger } from "./testDoubles.js";
import {
  buildBenefitNewRequest,
  buildRaffleClosingRequest,
  buildRaffleNewRequest,
  buildRaffleResultRequests,
  NotificationTriggers,
  shouldSendClosingReminder,
  tomorrowInArgentina,
  type NotificationSources,
  type RaffleInfo,
} from "./triggers.js";

const HOUR = 60 * 60 * 1000;
const NOW = new Date("2026-12-08T15:00:00.000Z"); // 12:00 en Argentina

const raffle = (extra: Partial<RaffleInfo> = {}): RaffleInfo => ({
  id: "11111111-1111-4111-8111-111111111111",
  title: "Teclado mecánico",
  status: "published",
  participationDeadline: new Date(NOW.getTime() + 10 * HOUR),
  publishedAt: new Date(NOW.getTime() - 48 * HOUR),
  proOnly: false,
  allowedCountry: null,
  allowedProvince: null,
  visibleInApp: true,
  ...extra,
});

const sources = (overrides: Partial<NotificationSources> = {}): NotificationSources => ({
  findRaffle: async () => raffle(),
  listPublishedRafflesClosingBetween: async () => [raffle()],
  listRaffleParticipantIds: async () => [1],
  findMerchant: async () => ({ id: 7, name: "Café", status: true, usersDisccount: 10 }),
  listVisibleEventsStartingOn: async () => [],
  findAppUserIdByForumIdentity: async () => 2,
  ...overrides,
});

const setup = (src: NotificationSources, users = [1, 2, 3]) => {
  const mem = createMemoryStore(
    users.map((id) => ({ userId: id, fcmToken: `tok-${id}`, preferences: null })),
  );
  const fake = createFakeMessenger();
  const dispatcher = NotificationDispatcher(mem.store, fake.messenger, silentLogger);
  const triggers = NotificationTriggers(dispatcher, src, { now: () => NOW, logger: silentLogger });
  return { ...mem, ...fake, triggers };
};

test("shouldSendClosingReminder: solo dentro de las 24 h y si no se publicó recién", () => {
  const now = NOW.getTime();
  assert.equal(shouldSendClosingReminder(raffle(), now), true);
  assert.equal(
    shouldSendClosingReminder(raffle({ participationDeadline: new Date(now + 30 * HOUR) }), now),
    false,
  );
  assert.equal(
    shouldSendClosingReminder(raffle({ participationDeadline: new Date(now - HOUR) }), now),
    false,
  );
  assert.equal(
    shouldSendClosingReminder(raffle({ publishedAt: new Date(now - 2 * HOUR) }), now),
    false,
    "recién publicado: ya recibió raffle_new",
  );
  assert.equal(shouldSendClosingReminder(raffle({ status: "closed" }), now), false);
  assert.equal(shouldSendClosingReminder(raffle({ visibleInApp: false }), now), false);
});

test("tomorrowInArgentina usa la fecha de Argentina, no la UTC", () => {
  // 01:30 UTC del 9/12 son las 22:30 del 8/12 en Argentina.
  assert.equal(tomorrowInArgentina(new Date("2026-12-09T01:30:00Z")), "2026-12-09");
  assert.equal(tomorrowInArgentina(new Date("2026-12-31T15:00:00Z")), "2027-01-01");
});

test("raffle_new: PRO y ubicación del sorteo pasan a la audiencia", () => {
  const req = buildRaffleNewRequest(
    raffle({ proOnly: true, allowedCountry: "Argentina", allowedProvince: "Córdoba" }),
  );
  assert.equal(req.type, "raffle_new");
  assert.deepEqual(req.audience, { kind: "pro", country: "Argentina", province: "Córdoba" });
  assert.equal(req.dedupeKey, `raffle_new:${raffle().id}`);
});

test("raffle_closing excluye a quienes ya participan", () => {
  const req = buildRaffleClosingRequest(raffle(), [4, 5]);
  assert.deepEqual(req.audience.excludeUserIds, [4, 5]);
  assert.equal(req.dedupeKey, `raffle_closing:${raffle().id}`);
});

test("raffle_result: ganador por un lado y participantes por otro; re-sorteo solo ganador", () => {
  const first = buildRaffleResultRequests({
    raffle: raffle(), winnerUserId: 2, drawNumber: 1, participantIds: [1, 2, 3], redraw: false,
  });
  assert.equal(first.length, 2);
  assert.deepEqual(first[0].audience, { kind: "users", userIds: [2] });
  assert.deepEqual(first[1].audience, { kind: "users", userIds: [1, 3] });
  assert.notEqual(first[0].dedupeKey, first[1].dedupeKey);

  const redraw = buildRaffleResultRequests({
    raffle: raffle(), winnerUserId: 3, drawNumber: 2, participantIds: [1, 2, 3], redraw: true,
  });
  assert.equal(redraw.length, 1);
  assert.equal(redraw[0].dedupeKey, `raffle_result:${raffle().id}:2:winner`);
});

test("benefit_new usa el id del comercio como targetId", () => {
  const req = buildBenefitNewRequest({ id: 7, name: "Café", status: true, usersDisccount: 10 });
  assert.equal(req.targetId, "7");
  assert.match(req.body, /10% de descuento/);
});

test("job raffle_closing: no duplica aunque corra varias veces", async () => {
  const { triggers, campaigns, batches } = setup(sources());
  assert.equal(await triggers.scanRaffleClosing(), 1);
  assert.equal(await triggers.scanRaffleClosing(), 0);
  assert.equal(campaigns.length, 1);
  // participa el usuario 1: solo se avisa a 2 y 3
  assert.deepEqual(batches[0].map((m) => m.token).sort(), ["tok-2", "tok-3"]);
});

test("evento de mañana: recién desde la hora configurada y una sola vez", async () => {
  const requested: string[] = [];
  const src = sources({
    listVisibleEventsStartingOn: async (date) => {
      requested.push(date);
      return [{ id: "e1", title: "Meetup", startDate: date, startTime: "19:00", place: "CABA", modality: null }];
    },
  });
  const early = NotificationTriggers(
    NotificationDispatcher(createMemoryStore([]).store, createFakeMessenger().messenger, silentLogger),
    src,
    { now: () => new Date("2026-12-08T10:00:00Z"), logger: silentLogger }, // 07:00 AR
  );
  assert.equal(await early.scanEventReminders(), 0);
  assert.equal(requested.length, 0);

  const { triggers, inbox } = setup(src);
  assert.equal(await triggers.scanEventReminders(), 1);
  assert.equal(await triggers.scanEventReminders(), 0);
  assert.deepEqual(requested, ["2026-12-09", "2026-12-09"]);
  assert.equal(inbox.length, 3);
  assert.match(inbox[0].title, /Mañana: Meetup/);
});

test("raffle.published: no avisa sorteos ocultos ni vencidos", async () => {
  const hidden = setup(sources({ findRaffle: async () => raffle({ visibleInApp: false }) }));
  assert.equal(await hidden.triggers.onRafflePublished("x"), 0);
  const expired = setup(
    sources({ findRaffle: async () => raffle({ participationDeadline: new Date(NOW.getTime() - HOUR) }) }),
  );
  assert.equal(await expired.triggers.onRafflePublished("x"), 0);
  const ok = setup(sources());
  assert.equal(await ok.triggers.handleDomainEvent({ type: "raffle.published", raffleId: "x" }), 1);
  assert.equal(await ok.triggers.handleDomainEvent({ type: "raffle.published", raffleId: "x" }), 0);
});

test("raffle.drawn: avisa al ganador y a los demás participantes", async () => {
  const { triggers, inbox } = setup(sources({ listRaffleParticipantIds: async () => [1, 2, 3] }));
  await triggers.handleDomainEvent({
    type: "raffle.drawn", raffleId: raffle().id, winnerUserId: 2, drawNumber: 1, redraw: false,
  });
  const winner = inbox.find((i) => i.userId === 2)!;
  assert.equal(winner.title, "¡Ganaste el sorteo!");
  assert.equal(inbox.filter((i) => i.title === "Ya hay ganador").length, 2);
});

test("forum_reply: no se notifica a uno mismo", async () => {
  const { triggers, inbox } = setup(sources());
  const base = { messageId: "m1", topicId: "t1", recipientUsername: "ana" };
  assert.equal(await triggers.onForumReply({ ...base, authorName: "Ana" }), 0);
  assert.equal(await triggers.onForumReply({ ...base, authorName: "Beto", topicTitle: "Hola" }), 1);
  assert.equal(await triggers.onForumReply({ ...base, authorName: "Beto" }), 0, "mismo messageId");
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].type, "forum_reply");
});
