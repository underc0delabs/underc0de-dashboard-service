import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMimeMessage, encodeQuotedPrintable, encodeWord, isStrictAddress, MimeInput } from "./mimeMessage.js";
import { forumExclusionReason, isMicrosoftDomain, roomThisTick } from "./forumCoordination.js";
import { missingForSending, readMailConfig } from "./mailConfig.js";

const base: MimeInput = {
  fromEmail: "sender@example.org",
  fromName: "Underc0de",
  to: "ana@example.com",
  replyTo: "reply@example.org",
  subject: "Ana, volvé a Underc0de 🚀",
  html: "<p>Hola Ana</p>",
  text: "Hola Ana\n.punto",
  headers: {
    "List-Unsubscribe": "<https://api.example.net/api/v1/mail/unsubscribe?t=abc.def>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  },
  date: new Date("2026-12-09T15:00:00Z"),
  boundary: "u0app-0123456789abcdef",
  messageId: "<abc123-u0app@example.org>",
};

const headerBlock = (data: string) => data.split("\r\n\r\n")[0];

const decodeQp = (s: string) =>
  Buffer.from(
    s
      .replace(/=\r\n/g, "")
      .replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))),
    "latin1",
  ).toString("utf8");

test("mime: cabeceras fijas en orden, asunto RFC 2047, baja de un clic y multipart/alternative", () => {
  const { data, messageId } = buildMimeMessage(base);
  assert.equal(messageId, "<abc123-u0app@example.org>");
  const names = headerBlock(data)
    .split("\r\n")
    .filter((l) => !l.startsWith(" "))
    .map((l) => l.split(":")[0]);
  assert.deepEqual(names, [
    "From",
    "To",
    "Reply-To",
    "Subject",
    "Date",
    "Message-ID",
    "MIME-Version",
    "Content-Type",
    "List-Unsubscribe",
    "List-Unsubscribe-Post",
  ]);
  assert.match(data, /^From: "Underc0de" <sender@example\.org>\r\n/);
  assert.match(data, /\r\nDate: Wed, 09 Dec 2026 15:00:00 \+0000\r\n/);
  assert.match(data, /\r\nSubject: =\?UTF-8\?B\?/);
  const subject = headerBlock(data).split("\r\nSubject: ")[1].split(/\r\n(?! )/)[0];
  const decoded = subject
    .split("\r\n ")
    .map((w) => Buffer.from(/^=\?UTF-8\?B\?(.*)\?=$/.exec(w)![1], "base64").toString("utf8"))
    .join("");
  assert.equal(decoded, base.subject);
  assert.match(data, /Content-Type: multipart\/alternative; boundary="u0app-0123456789abcdef"/);
  assert.match(data, /--u0app-0123456789abcdef--\r\n$/);
  // Todo el mensaje es ASCII de 7 bits.
  assert.ok(/^[\x00-\x7f]*$/.test(data));
  for (const line of data.split("\r\n")) assert.ok(line.length <= 200, line);
});

test("mime: el boundary y el Message-ID son aleatorios si no se fijan", () => {
  const a = buildMimeMessage({ ...base, boundary: undefined, messageId: undefined });
  const b = buildMimeMessage({ ...base, boundary: undefined, messageId: undefined });
  assert.notEqual(a.messageId, b.messageId);
  assert.match(a.messageId, /^<[0-9a-f]{32}-u0app@example\.org>$/);
  assert.notEqual(/boundary="([^"]+)"/.exec(a.data)![1], /boundary="([^"]+)"/.exec(b.data)![1]);
});

test("mime: quoted-printable con líneas <= 76, punto inicial como =2E, y vuelve al texto original", () => {
  const text = `.empieza con punto\n${"ñ".repeat(100)} fin \nlinea con = igual\t`;
  const qp = encodeQuotedPrintable(text);
  for (const line of qp.split("\r\n")) {
    assert.ok(line.length <= 76, `${line.length}: ${line}`);
    assert.ok(!line.startsWith("."), line);
  }
  assert.equal(decodeQp(qp), text.replace(/\n/g, "\r\n"));
});

test("mime: CR/LF/NUL en cualquier cabecera o dirección corta el armado (inyección)", () => {
  const bad: Partial<MimeInput>[] = [
    { subject: "Hola\r\nBcc: victima@example.com" },
    { subject: "Hola\nBcc: x@example.com" },
    { subject: "Hola\0" },
    { fromName: "Under\r\nBcc: x@example.com" },
    { to: "ana@example.com\r\nBcc: x@example.com" },
    { to: "ana@example.com, otro@example.com" },
    { to: "-ana@example.com" },
    { replyTo: "x@example.com\nBcc: z@example.com" },
    { headers: { "List-Unsubscribe": "<https://a.example/x>\r\nBcc: x@example.com" } },
    { headers: { Bcc: "x@example.com" } },
    { headers: { "Content-Type": "text/html" } },
    { headers: { "List-Unsubscribe": "<javascript:alert(1)>" } },
    { headers: { "List-Unsubscribe-Post": "otra cosa", "List-Unsubscribe": "<https://a.example/x>" } },
    { headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } },
  ];
  for (const patch of bad) assert.throws(() => buildMimeMessage({ ...base, ...patch }), JSON.stringify(patch));
});

test("mime: nombre visible no ASCII va codificado; con comillas también", () => {
  assert.match(buildMimeMessage({ ...base, fromName: "Comunidad Ñandú" }).data, /^From: =\?UTF-8\?B\?[^?]+\?= <sender@example\.org>/);
  assert.match(buildMimeMessage({ ...base, fromName: 'Under"c0de' }).data, /^From: =\?UTF-8\?B\?/);
  assert.equal(encodeWord("Hola"), "Hola");
  assert.match(encodeWord("=?UTF-8?B?trucho?="), /^=\?UTF-8\?B\?/);
});

test("isStrictAddress: solo direcciones simples", () => {
  assert.equal(isStrictAddress("ana.perez+x@example.com"), true);
  assert.equal(isStrictAddress("bounce@r.example.org"), true);
  for (const bad of ["-x@example.com", ".x@example.com", "a..b@example.com", "a@y", "a@-y.com", '"a"@example.com', "a b@example.com", "a@example.com\r\n", "a@example.com>", "<a@example.com>", "a@[1.2.3.4]"]) {
    assert.equal(isStrictAddress(bad), false, bad);
  }
});

test("coordinación: rebotes, dominios, bajas, excluidos y último mail del foro", () => {
  const now = 1_800_000_000;
  const opts = { nowSec: now, minDaysBetween: 7, excludedMembers: [98126] };
  const clean = { bounced: false, badDomainReason: null, member: null };
  assert.equal(forumExclusionReason(clean, opts), null);
  assert.match(forumExclusionReason({ ...clean, bounced: true }, opts)!, /rebote/);
  assert.match(forumExclusionReason({ ...clean, badDomainReason: "sin-mx" }, opts)!, /sin-mx/);
  const member = { idMembers: [5], announcements: 1, lastSentAt: null as number | null };
  assert.equal(forumExclusionReason({ ...clean, member }, opts), null);
  assert.match(forumExclusionReason({ ...clean, member: { ...member, announcements: 0 } }, opts)!, /baja/);
  assert.match(forumExclusionReason({ ...clean, member: { ...member, idMembers: [5, 98126] } }, opts)!, /excluido/);
  assert.match(forumExclusionReason({ ...clean, member: { ...member, lastSentAt: now - 3 * 86400 } }, opts)!, /hace poco/);
  assert.equal(forumExclusionReason({ ...clean, member: { ...member, lastSentAt: now - 8 * 86400 } }, opts), null);
  assert.equal(forumExclusionReason({ ...clean, member: { ...member, lastSentAt: now - 3 * 86400 } }, { ...opts, minDaysBetween: 0 }), null);
});

test("coordinación: cupo compartido con el foro y silencio mientras el foro manda", () => {
  const now = 1_800_000_000;
  const b = { ratePerMinute: 10, dailyLimit: 1500, appSentLast24h: 100, nowSec: now, quietMinutes: 15 };
  assert.equal(roomThisTick({ ...b, forum: null }), 10);
  assert.equal(roomThisTick({ ...b, forum: { sentLast24h: 1395, lastSentAt: now - 3600 } }), 5);
  assert.equal(roomThisTick({ ...b, forum: { sentLast24h: 1400, lastSentAt: now - 3600 } }), 0);
  assert.equal(roomThisTick({ ...b, forum: { sentLast24h: 1600, lastSentAt: now - 3600 } }), 0);
  assert.equal(roomThisTick({ ...b, forum: { sentLast24h: 10, lastSentAt: now - 60 } }), 0);
});

test("coordinación: familia Microsoft", () => {
  for (const e of ["a@hotmail.com", "a@outlook.es", "a@live.com.ar", "a@msn.com"]) assert.equal(isMicrosoftDomain(e), true, e);
  for (const e of ["a@example.com", "a@hotmail-fake.com", "a@microsoft.com"]) assert.equal(isMicrosoftDomain(e), false, e);
});

test("mailConfig smtp: lista para enviar solo con relay, sobre, coordinación y base del foro", () => {
  const env = {
    MAIL_SENDING_ENABLED: "true",
    MAIL_PROVIDER: "smtp",
    MAIL_FROM_EMAIL: "sender@example.org",
    MAIL_SMTP_SOCKET: "/run/forum-smtp/smtp.sock",
    MAIL_SMTP_ENVELOPE_FROM: "bounce@r.example.org",
    MAIL_UNSUBSCRIBE_SECRET: "x".repeat(40),
    MAIL_PUBLIC_BASE_URL: "https://api.example.net",
    FORUM_DB_HOST: "127.0.0.1",
    FORUM_DB_USER: "reader",
    FORUM_DB_NAME: "app",
  };
  const config = readMailConfig(env);
  assert.deepEqual(missingForSending(config), []);
  assert.equal(config.smtp?.socketPath, "/run/forum-smtp/smtp.sock");
  assert.equal(config.smtp?.port, 2525);
  assert.equal(config.smtp?.startTls, false);
  assert.equal(config.envelopeFrom, "bounce@r.example.org");
  assert.equal(config.pauseMicrosoft, true);
  assert.deepEqual(config.forumExcludedMembers, [98126, 180758]);
  // Interruptor: cualquier cosa distinta de "true" apaga.
  assert.ok(missingForSending(readMailConfig({ ...env, MAIL_SENDING_ENABLED: "TRUE" })).length > 0);
  assert.ok(missingForSending(readMailConfig({ ...env, MAIL_SENDING_ENABLED: undefined as any })).length > 0);
  assert.ok(missingForSending(readMailConfig({ ...env, MAIL_FORUM_COORDINATION: "false" })).length > 0);
  assert.ok(missingForSending(readMailConfig({ ...env, FORUM_DB_HOST: "" })).length > 0);
  assert.ok(missingForSending(readMailConfig({ ...env, MAIL_SMTP_SOCKET: "/run/../etc/x" })).length > 0);
  assert.ok(missingForSending(readMailConfig({ ...env, MAIL_SMTP_ENVELOPE_FROM: "a@example.com\r\nX", MAIL_FROM_EMAIL: "" })).length > 0);
  // Sobre inválido: no cae en silencio al MAIL_FROM_EMAIL.
  assert.equal(readMailConfig({ ...env, MAIL_SMTP_ENVELOPE_FROM: "-x@example.com" }).envelopeFrom, null);
  assert.equal(readMailConfig({ ...env, MAIL_SMTP_ENVELOPE_FROM: "" }).envelopeFrom, "sender@example.org");
  assert.equal(readMailConfig({ ...env, MAIL_SMTP_USER: "u\r\nx", MAIL_SMTP_PASSWORD: "p" }).smtp, null);
  assert.equal(readMailConfig({ ...env, MAIL_SMTP_HELO: "bad host\r\n" }).smtp?.helo, "api.underc0de.net");
});
