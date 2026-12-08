import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildForumActivityRequest,
  decodeForumText,
  extractQuotedMessageIds,
  ForumMessageForScan,
  planForumActivityNotifications,
} from "./forumActivity.js";

const NOW = 1_800_000_000;
const msg = (extra: Partial<ForumMessageForScan>): ForumMessageForScan => ({
  messageId: 100,
  topicId: 10,
  posterId: 1,
  posterName: "ana",
  posterTime: NOW - 60,
  isFirst: false,
  topicStarterId: 2,
  topicTitle: "Tema &quot;XSS&quot; &amp; más",
  quotedMessageIds: [],
  ...extra,
});

// Miembro N del foro → usuario de la app N*10.
const memberToUser = new Map([1, 2, 3, 4, 5].map((m) => [m, m * 10]));
const base = {
  quotedAuthors: new Map<number, number>(),
  mentions: new Map<number, number[]>(),
  followersByTopic: new Map<number, number[]>(),
  memberToUser,
  nowUnix: NOW,
  maxAgeSeconds: 6 * 3600,
};

test("citas: extrae ids con tope y solo dígitos", () => {
  const body =
    "[quote author=ana link=msg=55 date=1]hola[/quote] [quote link=msg=56]x[/quote] [quote author=x]sin link[/quote] link=msg=99";
  assert.deepEqual(extractQuotedMessageIds(body), [55, 56]);
  const many = Array.from({ length: 30 }, (_, i) => `[quote link=msg=${i + 1}]`).join("");
  assert.equal(extractQuotedMessageIds(many).length, 10);
  assert.deepEqual(extractQuotedMessageIds("[quote link=msg=1x]"), [1]);
});

test("decodifica entidades de SMF y saca caracteres de control", () => {
  assert.equal(decodeForumText("Tema &quot;XSS&quot; &amp; m&#225;s\u0007"), 'Tema "XSS" & más');
  assert.equal(decodeForumText("&lt;script&gt;"), "<script>");
});

test("respuesta: avisa al autor del tema y a los seguidores, nunca al que escribió", () => {
  const out = planForumActivityNotifications({
    ...base,
    messages: [msg({})],
    followersByTopic: new Map([[10, [30, 10]]]), // 10 = el que respondió
  });
  const byUser = Object.fromEntries(out.map((n) => [n.userId, n.kind]));
  assert.deepEqual(byUser, { 20: "reply", 30: "follow" });
  assert.equal(out[0].topicTitle, 'Tema "XSS" & más');
});

test("prioridad: mención > cita > respuesta > seguido; un aviso por usuario y tema", () => {
  const out = planForumActivityNotifications({
    ...base,
    messages: [msg({ quotedMessageIds: [55] })],
    quotedAuthors: new Map([[55, 2]]),
    mentions: new Map([[100, [2, 3]]]),
    followersByTopic: new Map([[10, [20, 30, 40]]]),
  });
  const byUser = Object.fromEntries(out.map((n) => [n.userId, n.kind]));
  assert.deepEqual(byUser, { 20: "mention", 30: "mention", 40: "follow" });
});

test("agrupa varias respuestas del mismo tema en un aviso (la más reciente)", () => {
  const out = planForumActivityNotifications({
    ...base,
    messages: [msg({ messageId: 100 }), msg({ messageId: 101, posterId: 3, posterName: "beto" })],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].messageId, 101);
  assert.equal(out[0].authorName, "beto");
});

test("tema nuevo: no avisa respuesta ni seguidores, sí menciones; viejos no se avisan", () => {
  const out = planForumActivityNotifications({
    ...base,
    messages: [msg({ isFirst: true, topicStarterId: 1 })],
    mentions: new Map([[100, [4]]]),
    followersByTopic: new Map([[10, [30]]]),
  });
  assert.deepEqual(out.map((n) => [n.userId, n.kind]), [[40, "mention"]]);
  const old = planForumActivityNotifications({ ...base, messages: [msg({ posterTime: NOW - 7 * 3600 })] });
  assert.equal(old.length, 0);
});

test("autocita y automención no avisan; miembros sin cuenta en la app se ignoran", () => {
  const out = planForumActivityNotifications({
    ...base,
    messages: [msg({ quotedMessageIds: [55], topicStarterId: 99 })],
    quotedAuthors: new Map([[55, 1]]),
    mentions: new Map([[100, [1, 77]]]),
  });
  assert.equal(out.length, 0);
});

test("el push tiene texto acotado, va a un solo usuario y se deduplica por mensaje y usuario", () => {
  const req = buildForumActivityRequest({
    userId: 20,
    kind: "quote",
    topicId: 10,
    messageId: 100,
    authorName: "ana",
    topicTitle: "x".repeat(500),
  });
  assert.equal(req.type, "forum_reply");
  assert.deepEqual(req.audience, { kind: "users", userIds: [20] });
  assert.equal(req.dedupeKey, "forum_reply:100:20");
  assert.ok(req.body.length <= 200);
  assert.equal(req.targetId, "10");
});
