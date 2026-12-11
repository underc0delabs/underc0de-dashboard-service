import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAndroidIntentUrl,
  inviteOgImagePath,
  jsonForScript,
  withPlayInstallReferrer,
  renderInvitePage,
  renderRaffleSharePage,
  truncate,
} from "./publicSharePages.js";

const stores = {
  playStoreUrl: "https://play.google.com/store/apps/details?id=org.underc0de",
  appStoreUrl: null,
};

test("renderRaffleSharePage incluye metas OG, deep link y escapa HTML", () => {
  const html = renderRaffleSharePage({
    raffleId: "abc-123",
    title: 'Notebook <script>alert("x")</script>',
    description: "Ganate una notebook & más",
    imageUrl: "https://api.example/uploads/raffles/a.png",
    canonicalUrl: "https://api.example/raffle/abc-123",
    stores,
  });
  assert.match(html, /<meta property="og:title" content="Notebook &lt;script&gt;/);
  assert.ok(!html.includes("<script>alert"));
  assert.match(html, /og:image" content="https:\/\/api\.example\/uploads\/raffles\/a\.png"/);
  assert.match(html, /og:description" content="Ganate una notebook &amp; más"/);
  assert.ok(html.includes("underc0de://raffle/abc-123"));
  assert.ok(html.includes("Descargar en Google Play"));
  assert.ok(!html.includes("App Store"));
});

test("renderInvitePage muestra el código y abre underc0de://invite", () => {
  const html = renderInvitePage({
    code: "ABCD2345",
    canonicalUrl: "https://api.example/invite/ABCD2345",
    stores: { ...stores, appStoreUrl: "https://apps.apple.com/app/id1" },
  });
  assert.ok(html.includes('<div class="code">ABCD2345</div>'));
  assert.ok(html.includes("underc0de://invite/ABCD2345"));
  assert.ok(html.includes("Descargar en App Store"));
});

test("buildAndroidIntentUrl arma el intent con fallback a Play Store", () => {
  assert.equal(
    buildAndroidIntentUrl("raffle/x", "https://play.google.com/x?id=1"),
    "intent://raffle/x#Intent;scheme=underc0de;package=org.underc0de;S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fx%3Fid%3D1;end",
  );
  assert.equal(
    buildAndroidIntentUrl("invite/A", null),
    "intent://invite/A#Intent;scheme=underc0de;package=org.underc0de;end",
  );
});

test("truncate corta con elipsis y normaliza espacios", () => {
  assert.equal(truncate("hola   mundo", 50), "hola mundo");
  assert.equal(truncate("abcdefghij", 5), "abcd…");
});

test("renderInvitePage con invitador y canal: OG por canal, escapa el usuario y pasa el canal", () => {
  const html = renderInvitePage({
    code: "ABCD2345",
    channel: "badge",
    inviter: { username: '"><script>alert(1)</script>' },
    canonicalUrl: "https://api.example/invite/ABCD2345?c=badge",
    imageUrl: "https://api.example/og/invite-badge.png",
    profileUrl: "https://api.example/u/x",
    stores,
  });
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt; ganó una insignia"));
  assert.ok(html.includes('og:image" content="https://api.example/og/invite-badge.png"'));
  assert.ok(html.includes('og:image:width" content="1200"'));
  assert.ok(html.includes("underc0de://invite/ABCD2345?c=badge"));
  // El link a la tienda lleva el código como install referrer.
  assert.ok(html.includes("referrer=ref%3DABCD2345%26c%3Dbadge"));
  assert.ok(html.includes('id="copy-code"'));
  // En iOS no se intenta abrir el esquema solo (Safari muestra un error si no está la app).
  assert.ok(html.includes('var autoOpen = "android"'));
});

test("renderInvitePage sin código válido no muestra ni atribuye código", () => {
  const html = renderInvitePage({
    code: null,
    canonicalUrl: "https://api.example/invite/NOEXISTE",
    stores,
  });
  assert.ok(!html.includes('class="code"'));
  assert.ok(!html.includes("referrer="));
  assert.ok(html.includes("Te invitaron a Underc0de"));
  assert.ok(html.includes("var copyText = null"));
});

test("inviteOgImagePath usa la imagen del canal o la genérica", () => {
  assert.equal(inviteOgImagePath("credential"), "/og/invite-credential.png");
  assert.equal(inviteOgImagePath("level"), "/og/invite-level.png");
  assert.equal(inviteOgImagePath("raffle"), "/og/invite-invite.png");
  assert.equal(inviteOgImagePath(null), "/og/invite-invite.png");
  assert.equal(inviteOgImagePath("../../etc/passwd"), "/og/invite-invite.png");
  assert.equal(inviteOgImagePath("constructor"), "/og/invite-invite.png");
  assert.equal(inviteOgImagePath("__proto__"), "/og/invite-invite.png");
});

test("withPlayInstallReferrer agrega el referrer sin romper la URL", () => {
  assert.equal(
    withPlayInstallReferrer(stores.playStoreUrl, "ABCD2345", "credential"),
    "https://play.google.com/store/apps/details?id=org.underc0de&referrer=ref%3DABCD2345%26c%3Dcredential",
  );
  assert.equal(withPlayInstallReferrer(null, "ABCD2345", null), null);
});

test("jsonForScript no deja cerrar el <script>", () => {
  assert.equal(jsonForScript("</script><b>"), '"\\u003c/script\\u003e\\u003cb\\u003e"');
});

test("invitación desde el reto del día: tiene su imagen y su texto", async () => {
  const { inviteOgImagePath } = await import("./publicSharePages.js");
  const { normalizeReferralChannel } = await import("../modules/referrals/core/referralPolicy.js");
  assert.equal(normalizeReferralChannel("challenge"), "challenge");
  assert.equal(inviteOgImagePath("challenge"), "/og/invite-challenge.png");
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(new URL("../../public/og/invite-challenge.png", import.meta.url)));
});
