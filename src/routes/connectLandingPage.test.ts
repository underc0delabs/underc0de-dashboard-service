import assert from "node:assert/strict";
import test from "node:test";
import { CONNECT_SHARE_CODE_PATTERN, renderConnectPage } from "./connectLandingPage.js";

const stores = {
  playStoreUrl: "https://play.google.com/store/apps/details?id=org.underc0de",
  appStoreUrl: "https://apps.apple.com/app/id1591350156",
};

test("renderConnectPage genérica: botón a la app, intent con fallback y tiendas", () => {
  const html = renderConnectPage({
    shareCode: "AbCdEf_12-34",
    member: null,
    canonicalUrl: "https://api.example/connect/AbCdEf_12-34",
    stores,
  });
  assert.ok(html.includes('href="underc0de://connect/AbCdEf_12-34"'));
  assert.ok(
    html.includes(
      "intent://connect/AbCdEf_12-34#Intent;scheme=underc0de;package=org.underc0de;S.browser_fallback_url=https%3A%2F%2Fplay.google.com",
    ),
  );
  assert.ok(html.includes("Abrir en la app"));
  assert.ok(html.includes("Instalá Underc0de para agregarlo de amigo"));
  assert.ok(html.includes('href="https://play.google.com/store/apps/details?id=org.underc0de"'));
  assert.ok(html.includes('href="https://apps.apple.com/app/id1591350156"'));
  assert.ok(html.includes("/brand/underc0de-mark.png"));
  assert.ok(html.includes('name="robots" content="noindex"'));
  assert.ok(!html.includes('class="member"'));
});

test("renderConnectPage con miembro escapa nombre, usuario y avatar", () => {
  const html = renderConnectPage({
    shareCode: "AbCdEf1234",
    member: {
      username: 'h4x<script>alert(1)</script>',
      displayName: 'Ana "<img src=x onerror=alert(1)>"',
      avatarUrl: "javascript:alert(1)",
    },
    canonicalUrl: "https://api.example/connect/AbCdEf1234",
    stores,
  });
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(!html.includes("javascript:alert"));
  assert.ok(html.includes("@h4x&lt;script&gt;"));
  assert.ok(html.includes('class="avatar initial"'));
});

test("renderConnectPage usa el avatar https", () => {
  const html = renderConnectPage({
    shareCode: "AbCdEf1234",
    member: { username: "ana", displayName: "Ana", avatarUrl: "https://api.example/uploads/a.png" },
    canonicalUrl: "https://api.example/connect/AbCdEf1234",
    stores: { playStoreUrl: null, appStoreUrl: null },
  });
  assert.ok(html.includes('src="https://api.example/uploads/a.png"'));
  assert.ok(html.includes("Sumá a Ana como amigo"));
  assert.ok(!html.includes('class="store"'));
});

test("CONNECT_SHARE_CODE_PATTERN mantiene la regla estricta", () => {
  assert.ok(CONNECT_SHARE_CODE_PATTERN.test("abcDEF12_-"));
  assert.ok(!CONNECT_SHARE_CODE_PATTERN.test("short"));
  assert.ok(!CONNECT_SHARE_CODE_PATTERN.test("abc/../def12"));
  assert.ok(!CONNECT_SHARE_CODE_PATTERN.test('abcdefgh"><'));
  assert.ok(!CONNECT_SHARE_CODE_PATTERN.test("a".repeat(65)));
});

test("GET /connect/<código>: valida el código y muestra al dueño si existe", async () => {
  const { default: express } = await import("express");
  const http = await import("node:http");
  const { ConnectRedirectRoute } = await import("./ConnectRedirectRoute.js");
  const repo = {
    findUserByShareCode: async (code: string) =>
      code === "Valid_Code-123"
        ? { id: 7, username: "ana", name: "Ana", lastname: "", avatar: null, is_pro: false }
        : null,
  };
  const app = express();
  app.use(ConnectRedirectRoute({ resolve: () => repo } as any));
  const server = app.listen(0);
  const port = (server.address() as { port: number }).port;
  const get = (path: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port, path }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        })
        .on("error", reject);
    });
  try {
    const found = await get("/connect/Valid_Code-123");
    assert.equal(found.status, 200);
    assert.ok(found.body.includes("@ana"));
    const unknown = await get("/connect/Unknown_Code-1");
    assert.equal(unknown.status, 200);
    assert.ok(!unknown.body.includes('class="member"'));
    assert.equal((await get("/connect/%3Cscript%3E")).status, 404);
    // Express no puede decodificar el parámetro: error 4xx, nunca la página.
    assert.ok((await get("/connect/%E0%A4%A")).status >= 400);
  } finally {
    server.close();
  }
});
