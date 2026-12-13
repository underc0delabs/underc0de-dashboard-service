import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import {
  androidFingerprintsFromEnv,
  androidPackageFromEnv,
  buildAppleAppSiteAssociation,
  buildAssetLinks,
  DEFAULT_ANDROID_SHA256_FINGERPRINTS,
  DEFAULT_IOS_APP_IDS,
  iosAppIdsFromEnv,
} from "./wellKnown.js";
import { WellKnownRoutes } from "./WellKnownRoutes.js";

const FP_A = Array.from({ length: 32 }, () => "AB").join(":");

test("las huellas por defecto son SHA-256 en formato AA:BB:..", () => {
  assert.equal(DEFAULT_ANDROID_SHA256_FINGERPRINTS.length, 2);
  for (const fp of DEFAULT_ANDROID_SHA256_FINGERPRINTS) {
    assert.match(fp, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  }
});

test("androidFingerprintsFromEnv acepta una lista y descarta basura", () => {
  assert.deepEqual(androidFingerprintsFromEnv(undefined), DEFAULT_ANDROID_SHA256_FINGERPRINTS);
  assert.deepEqual(androidFingerprintsFromEnv(" "), DEFAULT_ANDROID_SHA256_FINGERPRINTS);
  assert.deepEqual(androidFingerprintsFromEnv("nope,<script>"), DEFAULT_ANDROID_SHA256_FINGERPRINTS);
  assert.deepEqual(androidFingerprintsFromEnv(`${FP_A.toLowerCase()}, ${FP_A}, x`), [FP_A]);
});

test("androidPackageFromEnv e iosAppIdsFromEnv validan el formato", () => {
  assert.equal(androidPackageFromEnv(undefined), "org.underc0de");
  assert.equal(androidPackageFromEnv("com.example.app"), "com.example.app");
  assert.equal(androidPackageFromEnv("bad package"), "org.underc0de");
  assert.deepEqual(iosAppIdsFromEnv(""), DEFAULT_IOS_APP_IDS);
  assert.deepEqual(iosAppIdsFromEnv("ABCDE12345.com.x.y, nope"), ["ABCDE12345.com.x.y"]);
});

test("buildAssetLinks arma el formato de Digital Asset Links", () => {
  assert.deepEqual(buildAssetLinks("org.underc0de", [FP_A]), [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "org.underc0de",
        sha256_cert_fingerprints: [FP_A],
      },
    },
  ]);
});

test("buildAppleAppSiteAssociation incluye /connect y /u en ambos formatos", () => {
  const aasa = buildAppleAppSiteAssociation(["L7LZDTDRPZ.com.underc0de.org"]);
  const detail = aasa.applinks.details[0];
  assert.equal(detail.appID, "L7LZDTDRPZ.com.underc0de.org");
  assert.deepEqual(detail.appIDs, ["L7LZDTDRPZ.com.underc0de.org"]);
  assert.ok(detail.paths.includes("/connect/*"));
  assert.ok(detail.paths.includes("/u/*"));
  assert.ok(detail.components.some((c) => c["/"] === "/connect/*"));
  // Nada de la API ni de otras páginas.
  assert.ok(!detail.paths.some((p) => p.startsWith("/api")));
});

const get = (port: number, path: string) =>
  new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), body }),
        );
      })
      .on("error", reject);
  });

test("WellKnownRoutes sirve los dos archivos como JSON, sin redirección", async () => {
  const app = express();
  app.use(express.static("public"));
  app.use(WellKnownRoutes());
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const assetlinks = await get(port, "/.well-known/assetlinks.json");
    assert.equal(assetlinks.status, 200);
    assert.match(assetlinks.type, /^application\/json/);
    assert.equal(JSON.parse(assetlinks.body)[0].target.package_name, "org.underc0de");

    const aasa = await get(port, "/.well-known/apple-app-site-association");
    assert.equal(aasa.status, 200);
    assert.match(aasa.type, /^application\/json/);
    assert.equal(JSON.parse(aasa.body).applinks.details[0].appID, "L7LZDTDRPZ.com.underc0de.org");
  } finally {
    server.close();
  }
});
