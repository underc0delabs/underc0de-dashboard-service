import { test } from "node:test";
import assert from "node:assert/strict";
import { isAllowedCtaUrl, normalizeEmail, validateCampaignInput } from "./campaignInput.js";
import { renderCampaignEmail } from "./emailTemplate.js";
import { createUnsubscribeToken, verifyUnsubscribeToken } from "./unsubscribeToken.js";
import { missingForSending, publicConfigView, readMailConfig } from "./mailConfig.js";
import { signV4 } from "./sigv4.js";

const valid = {
  name: "Reactivación diciembre",
  subject: "{{nombre}}, volvé a Underc0de",
  preheader: "Hay novedades",
  heading: "Te extrañamos, {{nombre}}",
  body: "Hola {{nombre}}!\nHay sorteos nuevos.\n\n\n\nY beneficios PRO.",
  ctaLabel: "Abrir la app",
  ctaUrl: "https://underc0de.org/app",
  audience: "all",
};

test("validateCampaignInput: acepta una campaña válida y normaliza el texto", () => {
  const r = validateCampaignInput({ ...valid, subject: "  Hola\r\nBcc: x@y.com  " });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.value.subject, "Hola Bcc: x@y.com");
  assert.equal(r.value.ctaUrl, "https://underc0de.org/app");
  assert.equal(r.value.body, "Hola {{nombre}}!\nHay sorteos nuevos.\n\nY beneficios PRO.");
});

test("validateCampaignInput: rechaza faltantes, audiencias y enlaces no permitidos", () => {
  const r = validateCampaignInput({ ...valid, subject: "", audience: "admins", ctaUrl: "http://underc0de.org" });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.errors.length, 3);
  const half = validateCampaignInput({ ...valid, ctaUrl: "" });
  assert.equal(half.ok, false);
});

test("isAllowedCtaUrl: solo https a dominios propios o tiendas", () => {
  assert.equal(isAllowedCtaUrl("https://underc0de.org/foro"), true);
  assert.equal(isAllowedCtaUrl("https://api.underc0de.net/x"), true);
  assert.equal(isAllowedCtaUrl("https://play.google.com/store/apps/details?id=org.underc0de"), true);
  assert.equal(isAllowedCtaUrl("https://underc0de.org.evil.com/"), false);
  assert.equal(isAllowedCtaUrl("https://evilunderc0de.org/"), false);
  assert.equal(isAllowedCtaUrl("https://user:pass@underc0de.org/"), false);
  assert.equal(isAllowedCtaUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedCtaUrl("https://xn--underc0de-xyz.org/"), false);
  assert.equal(isAllowedCtaUrl("https://underc0de.org\\@evil.com/"), false);
  assert.equal(isAllowedCtaUrl("https://foo.underc0de.org/"), false);
  assert.equal(isAllowedCtaUrl("https://underc0de.org/a b"), false);
  assert.equal(isAllowedCtaUrl("https://underc0de.org:8443/"), false);
});

test("normalizeEmail: solo direcciones simples", () => {
  assert.equal(normalizeEmail("  Ana.Perez+x@Gmail.COM "), "ana.perez+x@gmail.com");
  assert.equal(normalizeEmail("a@b"), null);
  assert.equal(normalizeEmail('"a;b"@x.com'), null);
  assert.equal(normalizeEmail("a@x.com, b@y.com"), null);
  assert.equal(normalizeEmail("a(comment)@x.com"), null);
  assert.equal(normalizeEmail("a@x.com\r\nBcc: b@y.com"), null);
  assert.equal(normalizeEmail(null), null);
});

test("renderCampaignEmail: escapa todo, personaliza y agrega la baja", () => {
  const r = validateCampaignInput({ ...valid, body: "<script>alert(1)</script>\n\n<b>hola</b> {{nombre}}" });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const out = renderCampaignEmail(r.value, {
    firstName: "Ana <img src=x> Pérez",
    unsubscribeUrl: "https://api.underc0de.net/api/v1/mail/unsubscribe?t=1.abc",
  });
  assert.ok(!out.html.includes("<script>"));
  assert.ok(out.html.includes("&lt;script&gt;"));
  assert.ok(!out.html.includes("<img"));
  assert.ok(out.html.includes("unsubscribe?t=1.abc"));
  assert.ok(out.text.includes("Para darte de baja: https://api.underc0de.net/api/v1/mail/unsubscribe?t=1.abc"));
  assert.equal(out.subject, "Ana, volvé a Underc0de");
  const anon = renderCampaignEmail(r.value, { firstName: null, unsubscribeUrl: "https://x/y" });
  assert.equal(anon.subject, "Volvé a Underc0de");
  assert.ok(anon.html.includes("Te extrañamos</h1>"));
  assert.ok(!anon.html.includes("{{"));
  const evil = renderCampaignEmail(r.value, { firstName: "$`$`$`$'$&", unsubscribeUrl: "https://x/y" });
  assert.ok(!evil.subject.includes("$") && evil.subject.length < 40, evil.subject);
});

test("unsubscribeToken: firma, verifica y rechaza manipulaciones", () => {
  const secret = "s".repeat(40);
  const token = createUnsubscribeToken(secret, 1234);
  assert.equal(verifyUnsubscribeToken(secret, token), 1234);
  assert.equal(verifyUnsubscribeToken("otro".repeat(10), token), null);
  assert.equal(verifyUnsubscribeToken(secret, token.replace(/^1234/, "1235")), null);
  assert.equal(verifyUnsubscribeToken(secret, "1234"), null);
  assert.equal(verifyUnsubscribeToken(secret, ["x"]), null);
  assert.equal(verifyUnsubscribeToken(secret, createUnsubscribeToken(secret, 0)), 0);
});

test("mailConfig: apagado por defecto y sin secretos en la vista del panel", () => {
  const off = readMailConfig({});
  assert.equal(off.enabled, false);
  assert.ok(missingForSending(off).length >= 4);
  const env = {
    MAIL_SENDING_ENABLED: "true",
    MAIL_PROVIDER: "ses",
    MAIL_FROM_EMAIL: "novedades@underc0de.org",
    MAIL_UNSUBSCRIBE_SECRET: "x".repeat(32),
    PUBLIC_WEB_BASE_URL: "https://api.underc0de.net/",
    MAIL_SES_REGION: "us-east-1",
    MAIL_SES_ACCESS_KEY_ID: "AKIAEXAMPLE",
    MAIL_SES_SECRET_ACCESS_KEY: "supersecret",
    MAIL_RATE_PER_MINUTE: "99999",
  };
  const on = readMailConfig(env);
  assert.deepEqual(missingForSending(on), []);
  assert.equal(on.ratePerMinute, 300);
  assert.equal(on.publicBaseUrl, "https://api.underc0de.net");
  const view = JSON.stringify(publicConfigView(on));
  assert.ok(!view.includes("supersecret") && !view.includes("AKIAEXAMPLE") && !view.includes("x".repeat(32)));
  assert.equal(readMailConfig({ ...env, MAIL_SENDING_ENABLED: "TRUE" }).enabled, false);
  assert.ok(missingForSending(readMailConfig({ ...env, MAIL_UNSUBSCRIBE_SECRET: "corto" })).length > 0);
});

test("signV4: coincide con el ejemplo de la documentación de AWS", () => {
  const { signature } = signV4({
    method: "GET",
    host: "iam.amazonaws.com",
    path: "/",
    query: { Action: "ListUsers", Version: "2010-05-08" },
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    body: "",
    region: "us-east-1",
    service: "iam",
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    amzDate: "20150830T123600Z",
  });
  assert.equal(signature, "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
});
