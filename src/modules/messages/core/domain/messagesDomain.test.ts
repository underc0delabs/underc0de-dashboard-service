import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReplySubject,
  DEFAULT_PM_SUBJECT,
  groupConversations,
  messagePreview,
  MESSAGE_MAX_LENGTH,
  pageConversations,
  parseBefore,
  parseConversationsPage,
  parseForumMemberId,
  validateMessageBody,
} from "./messagesDomain.js";
import { buildPrivateMessagePush, privateMessageDedupeKey } from "./privateMessagePush.js";
import { buildPushData } from "../../../notifications/core/NotificationDispatcher.js";

const code = (c: string) => (e: any) => e?.code === c;

test("groupConversations: agrupa por el otro miembro, cuenta solo recibidos sin leer y ordena por el último", () => {
  const me = 10;
  const rows = [
    { pmId: 5, otherMemberId: 20, fromMe: false, unread: true },
    { pmId: 7, otherMemberId: 20, fromMe: true, unread: false },
    { pmId: 6, otherMemberId: 30, fromMe: false, unread: true },
    { pmId: 4, otherMemberId: 30, fromMe: false, unread: true },
    { pmId: 4, otherMemberId: 30, fromMe: false, unread: true }, // fila repetida
    { pmId: 9, otherMemberId: 40, fromMe: true, unread: true }, // "unread" en enviados no cuenta
    { pmId: 3, otherMemberId: me, fromMe: false, unread: true }, // a uno mismo: fuera
    { pmId: 8, otherMemberId: 0, fromMe: false, unread: true }, // id inválido: fuera
  ];
  assert.deepEqual(groupConversations(rows, me), [
    { otherMemberId: 40, lastPmId: 9, unread: 0 },
    { otherMemberId: 20, lastPmId: 7, unread: 1 },
    { otherMemberId: 30, lastPmId: 6, unread: 2 },
  ]);
});

test("pageConversations: páginas de 20 con hasMore", () => {
  const items = Array.from({ length: 45 }, (_, i) => i);
  assert.deepEqual(pageConversations(items, 1).items.length, 20);
  assert.equal(pageConversations(items, 2).hasMore, true);
  assert.deepEqual(pageConversations(items, 3), { items: [40, 41, 42, 43, 44], hasMore: false });
});

test("messagePreview: sin BBCode, sin citas, entidades decodificadas una vez y ≤120", () => {
  assert.equal(
    messagePreview("[quote author=x]viejo[/quote]Hola [b]amigo[/b] &amp;lt;script&amp;gt; [url=https://a.com]link[/url]<br>chau"),
    "Hola amigo &lt;script&gt; link (https://a.com) chau",
  );
  assert.equal(messagePreview("[img]https://x/y.png[/img]"), "[imagen]");
  const long = messagePreview("a".repeat(500));
  assert.equal(Array.from(long).length, 120);
  assert.ok(long.endsWith("…"));
  assert.equal(messagePreview(null), "");
});

test("validateMessageBody: 1–5000, sin controles (salvo \\n), normaliza \\r\\n", () => {
  assert.equal(validateMessageBody("  hola\r\nche\u0000‮​  "), "hola\nche");
  assert.equal(validateMessageBody("a\tb"), "ab");
  assert.equal(validateMessageBody("x".repeat(MESSAGE_MAX_LENGTH)).length, MESSAGE_MAX_LENGTH);
  // 5000 emojis = 5000 caracteres (no 10000 code units).
  assert.equal(Array.from(validateMessageBody("😀".repeat(MESSAGE_MAX_LENGTH))).length, MESSAGE_MAX_LENGTH);
  for (const bad of ["", "   ", "\u0000\u0001", "x".repeat(MESSAGE_MAX_LENGTH + 1), null, 42, ["x"], { body: "x" }]) {
    assert.throws(() => validateMessageBody(bad), code("UC-MSG-005"));
  }
});

test("parseForumMemberId / parseBefore / page: enteros estrictos, nunca uno mismo", () => {
  assert.equal(parseForumMemberId("177479", 1), 177479);
  for (const bad of ["12abc", "1e3", "-5", "0", "1.5", " 12", "", "99999999999", null, [1]]) {
    assert.throws(() => parseForumMemberId(bad, 1), code("UC-MSG-002"));
  }
  assert.throws(() => parseForumMemberId("7", 7), code("UC-MSG-002"));
  assert.equal(parseBefore(undefined), null);
  assert.equal(parseBefore("55"), 55);
  assert.throws(() => parseBefore("55 OR 1=1"), code("UC-MSG-002"));
  assert.equal(parseConversationsPage("3"), 3);
  assert.equal(parseConversationsPage("9999"), 50);
  assert.equal(parseConversationsPage("abc"), 1);
  assert.equal(parseConversationsPage(["2"]), 1);
});

test("buildReplySubject: Re: del último asunto (decodificado), sin Re: repetidos; si no, el de la app", () => {
  assert.equal(buildReplySubject(null), DEFAULT_PM_SUBJECT);
  assert.equal(buildReplySubject(""), DEFAULT_PM_SUBJECT);
  assert.equal(buildReplySubject("Pregunta sobre &quot;nmap&quot;"), 'Re: Pregunta sobre "nmap"');
  assert.equal(buildReplySubject("Re: RE: Hola"), "Re: Hola");
  assert.equal(Array.from(buildReplySubject("x".repeat(300))).length, 100);
});

test("push de PM: tipo, datos y dedupeKey iguales desde el envío y desde el cron", () => {
  const req = buildPrivateMessagePush({
    pmId: 99,
    recipientUserId: 5,
    senderMemberId: 177479,
    senderName: "Santino Ruiz",
    body: "[b]Hola[/b] che",
  });
  assert.equal(req.type, "private_message");
  assert.equal(req.title, "Nuevo mensaje de Santino Ruiz");
  assert.equal(req.body, "Hola che");
  assert.deepEqual(req.audience, { kind: "users", userIds: [5] });
  assert.equal(req.dedupeKey, privateMessageDedupeKey(99, 5));
  const data = buildPushData(req.type, req.targetId, 1, req.pushData);
  assert.equal(data.type, "private_message");
  assert.equal(data.forumMemberId, "177479");
  // pushData no puede pisar las claves propias.
  assert.equal(buildPushData("private_message", "1", 7, { type: "x", notificationId: "y" }).type, "private_message");
  assert.equal(buildPushData("private_message", "1", 7, { notificationId: "y" }).notificationId, "7");
});

test("dedupe: el envío desde la app y el cron con el mismo PM mandan UNA push", async () => {
  const { NotificationDispatcher } = await import("../../../notifications/core/NotificationDispatcher.js");
  const { createMemoryStore, createFakeMessenger, silentLogger } = await import("../../../notifications/core/testDoubles.js");
  const { store, campaigns } = createMemoryStore([{ userId: 5, fcmToken: "tok", preferences: null }]);
  const { messenger, batches } = createFakeMessenger();
  const dispatcher = NotificationDispatcher(store, messenger, silentLogger);
  const fromApp = buildPrivateMessagePush({ pmId: 99, recipientUserId: 5, senderMemberId: 1, senderName: "App", body: "hola" });
  const fromCron = buildPrivateMessagePush({ pmId: 99, recipientUserId: 5, senderMemberId: 1, senderName: "Foro", body: "hola" });
  const first = await dispatcher.dispatch(fromApp);
  const second = await dispatcher.dispatch(fromCron);
  assert.equal(first.pushSentCount, 1);
  assert.equal(second.skipped, "duplicate");
  assert.equal(campaigns.length, 1);
  assert.equal(batches.flat().length, 1);
  assert.equal(batches[0][0].data.forumMemberId, "1");
  assert.equal(batches[0][0].data.type, "private_message");

  // Con la categoría "foro" apagada no llega.
  const off = createMemoryStore([{ userId: 5, fcmToken: "tok", preferences: { forum: false } }]);
  const offMessenger = createFakeMessenger();
  const r = await NotificationDispatcher(off.store, offMessenger.messenger, silentLogger).dispatch(fromApp);
  assert.equal(r.recipientCount, 0);
  assert.equal(offMessenger.batches.length, 0);
});
