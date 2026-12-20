import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import {
  buildLatestVersionInfo,
  compareSemver,
  createIosVersionCache,
  parsePlatform,
  parseSemver,
  STORE_URLS,
  versionFromItunesLookup,
} from "./appVersion.js";
import { AppVersionRoute } from "../../routes/AppVersionRoute.js";

const lookup = (version: unknown, extra: Record<string, unknown> = {}) => ({
  resultCount: 1,
  results: [{ bundleId: "com.underc0de.org", trackId: 1591350156, version, ...extra }],
});

test("parsePlatform solo acepta ios y android", () => {
  assert.equal(parsePlatform("ios"), "ios");
  assert.equal(parsePlatform(" Android "), "android");
  for (const bad of [undefined, "", "web", ["ios"], "ios;rm", { a: 1 }]) {
    assert.equal(parsePlatform(bad), null);
  }
});

test("parseSemver es estricto", () => {
  assert.equal(parseSemver("4.1.0"), "4.1.0");
  assert.equal(parseSemver(" 10.0.12 "), "10.0.12");
  for (const bad of ["4.1", "v4.1.0", "4.1.0-beta", "04.1.0", "4.1.0.1", "<script>", "", null, 4, "99999.0.0"]) {
    assert.equal(parseSemver(bad), null, String(bad));
  }
});

test("compareSemver compara numéricamente", () => {
  assert.equal(compareSemver("4.1.0", "4.1.0"), 0);
  assert.equal(compareSemver("4.1.0", "4.10.0"), -1);
  assert.equal(compareSemver("4.2.0", "4.1.9"), 1);
  assert.equal(compareSemver("3.9.9", "4.0.0"), -1);
});

test("versionFromItunesLookup exige bundle e id esperados y versión válida", () => {
  assert.equal(versionFromItunesLookup(lookup("4.1.0")), "4.1.0");
  assert.equal(versionFromItunesLookup(lookup("4.1.0", { bundleId: "com.otro" })), null);
  assert.equal(versionFromItunesLookup(lookup("4.1.0", { trackId: 1 })), null);
  assert.equal(versionFromItunesLookup(lookup("4.1.0<b>")), null);
  assert.equal(versionFromItunesLookup({ results: "x" }), null);
  assert.equal(versionFromItunesLookup(null), null);
});

test("buildLatestVersionInfo: android desde env, ios desde la tienda o env", () => {
  const env = {
    APP_LATEST_VERSION_ANDROID: "4.1.0",
    APP_LATEST_VERSION_IOS: "4.0.0",
    APP_MIN_VERSION_ANDROID: "3.0.0",
  };
  assert.deepEqual(buildLatestVersionInfo("android", env, null), {
    platform: "android",
    latestVersion: "4.1.0",
    minVersion: "3.0.0",
    storeUrl: STORE_URLS.android,
  });
  assert.equal(buildLatestVersionInfo("ios", env, "4.1.0").latestVersion, "4.1.0");
  assert.equal(buildLatestVersionInfo("ios", env, null).latestVersion, "4.0.0");
  assert.equal(buildLatestVersionInfo("ios", {}, null).latestVersion, null);
  // Basura en el env => null, nunca se devuelve tal cual.
  assert.equal(buildLatestVersionInfo("android", { APP_LATEST_VERSION_ANDROID: "4.1.0\"<x>" }, null).latestVersion, null);
  // Mínima mayor que la última se ignora (no bloquear a todos por un error de tipeo).
  assert.equal(
    buildLatestVersionInfo("android", { APP_LATEST_VERSION_ANDROID: "4.1.0", APP_MIN_VERSION_ANDROID: "5.0.0" }, null).minVersion,
    null,
  );
});

test("createIosVersionCache: cachea, reintenta y conserva el último valor bueno", async () => {
  let now = 0;
  let calls = 0;
  let next: () => Promise<unknown> = async () => lookup("4.1.0");
  const get = createIosVersionCache(
    () => {
      calls++;
      return next();
    },
    { ttlMs: 1000, retryMs: 100, now: () => now },
  );
  assert.equal(await get(), "4.1.0");
  assert.equal(await get(), "4.1.0");
  assert.equal(calls, 1);

  now = 1000;
  next = async () => {
    throw new Error("timeout");
  };
  assert.equal(await get(), "4.1.0");
  assert.equal(calls, 2);
  now = 1050; // dentro del retry: no vuelve a pedir
  assert.equal(await get(), "4.1.0");
  assert.equal(calls, 2);

  now = 1100;
  next = async () => lookup("4.2.0");
  assert.equal(await get(), "4.2.0");
  assert.equal(calls, 3);
});

test("createIosVersionCache: una sola consulta en vuelo", async () => {
  let calls = 0;
  const get = createIosVersionCache(async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 10));
    return lookup("4.1.0");
  });
  const results = await Promise.all([get(), get(), get()]);
  assert.deepEqual(results, ["4.1.0", "4.1.0", "4.1.0"]);
  assert.equal(calls, 1);
});

const getJson = (port: number, path: string) =>
  new Promise<{ status: number; cache: string; body: any }>((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, cache: String(res.headers["cache-control"]), body: JSON.parse(body) }),
        );
      })
      .on("error", reject);
  });

test("GET /app/latest-version responde por plataforma y valida la entrada", async () => {
  const app = express();
  app.use(
    "/api/v1",
    AppVersionRoute({
      fetchItunes: async () => lookup("4.1.0"),
      env: { APP_LATEST_VERSION_ANDROID: "4.0.5" },
    }),
  );
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const ios = await getJson(port, "/api/v1/app/latest-version?platform=ios");
    assert.equal(ios.status, 200);
    assert.match(ios.cache, /public, max-age=600/);
    assert.deepEqual(ios.body.result, {
      platform: "ios",
      latestVersion: "4.1.0",
      minVersion: null,
      storeUrl: STORE_URLS.ios,
    });
    const android = await getJson(port, "/api/v1/app/latest-version?platform=android");
    assert.equal(android.body.result.latestVersion, "4.0.5");
    assert.equal(android.body.result.storeUrl, STORE_URLS.android);

    for (const q of ["", "?platform=web", "?platform[]=ios", "?platform=ios&platform=android"]) {
      const bad = await getJson(port, `/api/v1/app/latest-version${q}`);
      assert.equal(bad.status, 400, q);
      assert.equal(bad.body.code, "UC-VER-400");
    }
  } finally {
    server.close();
  }
});
