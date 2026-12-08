import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { WalletActions, WalletPorts } from "./walletActionsProvider.js";
import { IWalletRepository, WalletPassRow } from "../repository/IWalletRepository.js";
import { readAppleWalletConfig, readGoogleWalletConfig } from "../domain/walletConfig.js";

const memoryRepo = () => {
  const passes: (WalletPassRow & { tokenHash?: string | null; tokenExp?: Date | null })[] = [];
  const regs: { deviceLibraryIdentifier: string; pushToken: string; passTypeIdentifier: string; serialNumber: string }[] = [];
  let n = 0;
  const repo: IWalletRepository = {
    async findPassByUserId(userId) {
      return passes.find((p) => p.userId === userId) ?? null;
    },
    async findPassBySerial(serial) {
      return passes.find((p) => p.serialNumber === serial) ?? null;
    },
    async ensurePass(userId, fingerprint) {
      const found = passes.find((p) => p.userId === userId);
      if (found) return { ...found };
      n += 1;
      const row = {
        id: n,
        userId,
        serialNumber: `serial-${n}`,
        authenticationToken: `auth-token-${n}-xxxxxxxxxxxxxxxx`,
        fingerprint,
        passUpdatedAt: new Date("2026-01-01T00:00:00Z"),
        googleObjectIssued: false,
      };
      passes.push(row);
      return { ...row };
    },
    async markPassUpdated(serial, fingerprint, at) {
      const p = passes.find((x) => x.serialNumber === serial)!;
      p.fingerprint = fingerprint;
      p.passUpdatedAt = at;
    },
    async setGoogleObjectIssued(userId) {
      passes.find((p) => p.userId === userId)!.googleObjectIssued = true;
    },
    async setDownloadToken(userId, hash, exp) {
      const p = passes.find((x) => x.userId === userId)!;
      p.tokenHash = hash;
      p.tokenExp = exp;
    },
    async consumeDownloadToken(hash, now) {
      const p = passes.find((x) => x.tokenHash === hash && x.tokenExp! > now);
      if (!p) return null;
      p.tokenHash = null;
      return p.userId;
    },
    async upsertRegistration(reg) {
      const found = regs.find(
        (r) =>
          r.deviceLibraryIdentifier === reg.deviceLibraryIdentifier &&
          r.passTypeIdentifier === reg.passTypeIdentifier &&
          r.serialNumber === reg.serialNumber
      );
      if (found) {
        found.pushToken = reg.pushToken;
        return false;
      }
      regs.push({ ...reg });
      return true;
    },
    async deleteRegistration(device, type, serial) {
      const i = regs.findIndex(
        (r) => r.deviceLibraryIdentifier === device && r.passTypeIdentifier === type && r.serialNumber === serial
      );
      if (i >= 0) regs.splice(i, 1);
    },
    async listRegistrationsForDevice(device, type) {
      const serials = regs
        .filter((r) => r.deviceLibraryIdentifier === device && r.passTypeIdentifier === type)
        .map((r) => r.serialNumber);
      return passes.filter((p) => serials.includes(p.serialNumber)).map((p) => ({ ...p }));
    },
    async listPushTokensForSerial(serial) {
      return regs.filter((r) => r.serialNumber === serial).map((r) => r.pushToken);
    },
    async deleteRegistrationsByPushToken(token) {
      for (let i = regs.length - 1; i >= 0; i -= 1) if (regs[i].pushToken === token) regs.splice(i, 1);
    },
  };
  return { repo, passes, regs };
};

const APPLE_ENV = {
  APPLE_WALLET_PASS_TYPE_ID: "pass.test.underc0de",
  APPLE_WALLET_TEAM_ID: "L7LZDTDRPZ",
  APPLE_WALLET_CERT_PATH: "/fake/cert.pem",
  APPLE_WALLET_KEY_PATH: "/fake/key.pem",
  APPLE_WALLET_WWDR_PATH: "/fake/wwdr.pem",
  PUBLIC_BASE_URL: "https://api.underc0de.net",
  APPLE_WALLET_UPDATES_ENABLED: "true",
};
const GOOGLE_ENV = {
  GOOGLE_WALLET_ISSUER_ID: "3388000000012345678",
  GOOGLE_WALLET_SERVICE_ACCOUNT_PATH: "/fake/sa.json",
  PUBLIC_BASE_URL: "https://api.underc0de.net",
};

const setup = (env: Record<string, string> = { ...APPLE_ENV, ...GOOGLE_ENV }) => {
  const mem = memoryRepo();
  const users: Record<number, any> = {
    7: { id: 7, username: "dinno", fullName: "Juan Pérez", vip: false, status: true, createdAt: "2024-01-01" },
  };
  const pushes: string[][] = [];
  const googleUpdates: any[] = [];
  const signed: any[] = [];
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let clock = new Date("2026-02-01T00:00:00Z");
  const ports: WalletPorts = {
    readAppleConfig: () => readAppleWalletConfig(env),
    readGoogleConfig: () => readGoogleWalletConfig(env),
    getUserById: async (id) => users[id] ?? null,
    ensureShareCode: async () => "code12345",
    signApplePass: (json) => {
      signed.push(json);
      return Buffer.from("PKfake");
    },
    pushPassUpdates: async (tokens) => {
      pushes.push(tokens);
      return tokens.map((t) => ({ pushToken: t, invalidToken: t === "dead-token" }));
    },
    loadGoogleServiceAccount: () => ({
      client_email: "sa@test.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    }),
    ensureGoogleClass: async () => true,
    updateGoogleObject: async (_a, object) => {
      googleUpdates.push(object);
      return "updated";
    },
    now: () => clock,
  };
  const actions = WalletActions(mem.repo, ports);
  return {
    actions,
    ...mem,
    users,
    pushes,
    googleUpdates,
    signed,
    tick: (ms: number) => (clock = new Date(clock.getTime() + ms)),
  };
};

const register = (t: ReturnType<typeof setup>, auth: string, pushToken = "push-1") =>
  t.actions.registerDevice({
    deviceLibraryIdentifier: "device-1",
    passTypeIdentifier: "pass.test.underc0de",
    serialNumber: "serial-1",
    authorization: auth,
    pushToken,
  });

describe("Wallet sin configurar", () => {
  it("Apple responde UC-WAL-001 (503) y Google UC-WAL-002 (503); el estado lo informa", async () => {
    const t = setup({});
    await assert.rejects(t.actions.getApplePass(7), (e: any) => e.code === "UC-WAL-001" && e.status === 503);
    await assert.rejects(t.actions.createAppleDownloadLink(7), (e: any) => e.code === "UC-WAL-001");
    await assert.rejects(t.actions.getGoogleSaveUrl(7), (e: any) => e.code === "UC-WAL-002" && e.status === 503);
    assert.deepEqual(t.actions.getStatus(), {
      apple: { available: false, updates: false },
      google: { available: false },
    });
  });

  it("el web service de PassKit responde UC-WAL-005 con el flag apagado", async () => {
    const t = setup({ ...APPLE_ENV, APPLE_WALLET_UPDATES_ENABLED: "false" });
    await assert.rejects(
      t.actions.listUpdatedSerials({ deviceLibraryIdentifier: "d", passTypeIdentifier: "pass.test.underc0de" }),
      (e: any) => e.code === "UC-WAL-005"
    );
  });
});

describe("pase de Apple", () => {
  it("genera el pase con serial, token y web service", async () => {
    const t = setup();
    const file = await t.actions.getApplePass(7);
    assert.equal(file.serialNumber, "serial-1");
    const json = t.signed[0];
    assert.equal(json.serialNumber, "serial-1");
    assert.equal(json.webServiceURL, "https://api.underc0de.net/api/v1/wallet/passkit");
    assert.equal(json.authenticationToken, t.passes[0].authenticationToken);
  });

  it("usuario inexistente o inactivo", async () => {
    const t = setup();
    await assert.rejects(t.actions.getApplePass(99), (e: any) => e.name === "UserNotExistException");
    t.users[7].status = false;
    await assert.rejects(t.actions.getApplePass(7), (e: any) => e.name === "UserNotActiveException");
  });

  it("el link de descarga sirve una sola vez y vence a los 5 minutos", async () => {
    const t = setup();
    const { url } = await t.actions.createAppleDownloadLink(7);
    assert.match(url, /^https:\/\/api\.underc0de\.net\/api\/v1\/wallet\/apple\/download\/[\w-]{40,}$/);
    const token = url.split("/").pop()!;
    const file = await t.actions.downloadApplePassByToken(token);
    assert.equal(file.serialNumber, "serial-1");
    await assert.rejects(t.actions.downloadApplePassByToken(token), (e: any) => e.code === "UC-WAL-004");

    const second = (await t.actions.createAppleDownloadLink(7)).url.split("/").pop()!;
    t.tick(5 * 60 * 1000 + 1);
    await assert.rejects(t.actions.downloadApplePassByToken(second), (e: any) => e.code === "UC-WAL-004");
    await assert.rejects(t.actions.downloadApplePassByToken("../../etc"), (e: any) => e.code === "UC-WAL-004");
  });
});

describe("web service de PassKit", () => {
  it("registra con ApplePass <token> válido y rechaza el resto", async () => {
    const t = setup();
    await t.actions.getApplePass(7);
    const auth = `ApplePass ${t.passes[0].authenticationToken}`;
    assert.equal(await register(t, "ApplePass otro-token"), "unauthorized");
    assert.equal(await register(t, t.passes[0].authenticationToken), "unauthorized");
    assert.equal(await register(t, auth), "created");
    assert.equal(await register(t, auth), "exists");
    assert.equal(await register(t, auth, ""), "bad_request");
    assert.equal(
      await t.actions.registerDevice({
        deviceLibraryIdentifier: "device-1",
        passTypeIdentifier: "pass.otro",
        serialNumber: "serial-1",
        authorization: auth,
        pushToken: "p",
      }),
      "unauthorized"
    );
  });

  it("lista pases actualizados según passesUpdatedSince y entrega el pase", async () => {
    const t = setup();
    await t.actions.getApplePass(7);
    const auth = `ApplePass ${t.passes[0].authenticationToken}`;
    await register(t, auth);
    const first = await t.actions.listUpdatedSerials({
      deviceLibraryIdentifier: "device-1",
      passTypeIdentifier: "pass.test.underc0de",
    });
    assert.deepEqual(first?.serialNumbers, ["serial-1"]);
    const nothing = await t.actions.listUpdatedSerials({
      deviceLibraryIdentifier: "device-1",
      passTypeIdentifier: "pass.test.underc0de",
      passesUpdatedSince: first!.lastUpdated,
    });
    assert.equal(nothing, null);

    // Pasa a PRO sin que corra el hook: la lista igual lo detecta.
    t.users[7].vip = true;
    t.tick(1000);
    const changed = await t.actions.listUpdatedSerials({
      deviceLibraryIdentifier: "device-1",
      passTypeIdentifier: "pass.test.underc0de",
      passesUpdatedSince: first!.lastUpdated,
    });
    assert.deepEqual(changed?.serialNumbers, ["serial-1"]);

    const pass = await t.actions.getLatestPass({
      passTypeIdentifier: "pass.test.underc0de",
      serialNumber: "serial-1",
      authorization: auth,
    });
    assert.ok(typeof pass === "object");
    assert.equal(t.signed.at(-1).generic.headerFields[0].value, "PRO");
    const notModified = await t.actions.getLatestPass({
      passTypeIdentifier: "pass.test.underc0de",
      serialNumber: "serial-1",
      authorization: auth,
      ifModifiedSince: new Date(t.passes[0].passUpdatedAt.getTime() + 500).toUTCString(),
    });
    assert.equal(notModified, "not_modified");
    assert.equal(
      await t.actions.getLatestPass({
        passTypeIdentifier: "pass.test.underc0de",
        serialNumber: "serial-1",
        authorization: "ApplePass malo",
      }),
      "unauthorized"
    );
  });

  it("baja de dispositivo", async () => {
    const t = setup();
    await t.actions.getApplePass(7);
    const auth = `ApplePass ${t.passes[0].authenticationToken}`;
    await register(t, auth);
    assert.equal(
      await t.actions.unregisterDevice({
        deviceLibraryIdentifier: "device-1",
        passTypeIdentifier: "pass.test.underc0de",
        serialNumber: "serial-1",
        authorization: auth,
      }),
      true
    );
    assert.equal(t.regs.length, 0);
  });
});

describe("hook de cambios (FREE/PRO, nombre, QR)", () => {
  it("sin pase emitido no hace nada", async () => {
    const t = setup();
    await t.actions.onUserMaybeChanged(7);
    assert.equal(t.passes.length, 0);
    assert.equal(t.pushes.length, 0);
  });

  it("si cambió algo visible avisa por APNs y a Google; si no, no", async () => {
    const t = setup();
    await t.actions.getApplePass(7);
    await t.actions.getGoogleSaveUrl(7);
    const auth = `ApplePass ${t.passes[0].authenticationToken}`;
    await register(t, auth, "push-ok");
    await t.actions.registerDevice({
      deviceLibraryIdentifier: "device-2",
      passTypeIdentifier: "pass.test.underc0de",
      serialNumber: "serial-1",
      authorization: auth,
      pushToken: "dead-token",
    });

    await t.actions.onUserMaybeChanged(7);
    assert.equal(t.pushes.length, 0, "sin cambios no hay push");

    t.users[7].vip = true;
    t.tick(1000);
    await t.actions.onUserMaybeChanged(7);
    assert.deepEqual(t.pushes, [["push-ok", "dead-token"]]);
    assert.equal(t.googleUpdates.length, 1);
    assert.equal(t.googleUpdates[0].subheader.defaultValue.value, "Miembro PRO");
    // El token que APNs rechazó se borra.
    assert.deepEqual(t.regs.map((r) => r.pushToken), ["push-ok"]);

    t.users[7].fullName = "Juan P.";
    t.tick(1000);
    await t.actions.onUserMaybeChanged(7);
    assert.equal(t.pushes.length, 2);
  });

  it("Google: devuelve la URL de guardado y marca el objeto como emitido", async () => {
    const t = setup();
    const { saveUrl } = await t.actions.getGoogleSaveUrl(7);
    assert.ok(saveUrl.startsWith("https://pay.google.com/gp/v/save/"));
    assert.equal(t.passes[0].googleObjectIssued, true);
  });
});
