import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAndroidIntentUrl,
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
