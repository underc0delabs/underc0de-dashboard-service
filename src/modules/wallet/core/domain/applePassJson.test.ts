import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import forge from "node-forge";
import { buildApplePassJson, PASS_COLORS, PASS_LOCALIZATIONS } from "./applePassJson.js";
import {
  buildCredentialQrValue,
  memberPassFingerprint,
  toMemberPassData,
} from "./memberPass.js";
import { readAppleWalletConfig, readGoogleWalletConfig } from "./walletConfig.js";
import { signApplePass } from "../../infrastructure/services/applePassSigner.js";

const user = (over: Record<string, unknown> = {}) => ({
  id: 7,
  username: "dinno",
  name: "Juan",
  lastname: "Pérez",
  fullName: "Juan Pérez",
  vip: false,
  createdAt: "2024-03-15T12:00:00.000Z",
  forumUserId: "1234",
  status: true,
  ...over,
});

const identity = {
  passTypeIdentifier: "pass.test.underc0de",
  teamIdentifier: "TEAMID1234",
  organizationName: "Underc0de",
  serialNumber: "SERIAL-1",
};

const fields = (pass: any, section: string) =>
  Object.fromEntries(pass.generic[section].map((f: any) => [f.key, f]));

describe("datos de la credencial", () => {
  it("el QR codifica lo mismo que la credencial de la app (<origen>/connect/<shareCode>)", () => {
    assert.equal(
      buildCredentialQrValue("https://api.underc0de.net/", " AbCd_1234 "),
      "https://api.underc0de.net/connect/AbCd_1234"
    );
    const data = toMemberPassData(user(), "AbCd_1234", "https://api.underc0de.net");
    assert.equal(data.qrValue, "https://api.underc0de.net/connect/AbCd_1234");
  });

  it("arma nombre, usuario, nivel, miembro desde y n.º de miembro", () => {
    const data = toMemberPassData(
      user({ fullName: undefined, vip: true, forumUserId: "#99" }),
      "code12345",
      "https://x.test"
    );
    assert.equal(data.fullName, "Juan Pérez");
    assert.equal(data.username, "dinno");
    assert.equal(data.isPro, true);
    assert.equal(data.memberSince?.toISOString(), "2024-03-15T12:00:00.000Z");
    assert.equal(data.memberNumber, "99");
  });

  it("la huella cambia si cambia el nivel, el nombre o el QR, y no por otra cosa", () => {
    const base = memberPassFingerprint(toMemberPassData(user(), "code12345", "https://x.test"));
    const same = memberPassFingerprint(
      toMemberPassData(user({ phone: "123" }), "code12345", "https://x.test")
    );
    assert.equal(base, same);
    for (const changed of [
      toMemberPassData(user({ vip: true }), "code12345", "https://x.test"),
      toMemberPassData(user({ fullName: "Otro" }), "code12345", "https://x.test"),
      toMemberPassData(user(), "otroCodigo", "https://x.test"),
    ]) {
      assert.notEqual(memberPassFingerprint(changed), base);
    }
  });

  it("staff: cambia la huella solo del staff; la de los demás queda igual que antes", () => {
    const plain = toMemberPassData(user(), "code12345", "https://x.test");
    const noStaff = toMemberPassData(user(), "code12345", "https://x.test", { isStaff: false });
    const staff = toMemberPassData(user(), "code12345", "https://x.test", { isStaff: true });
    assert.equal(plain.isStaff, false);
    assert.equal(staff.isStaff, true);
    assert.equal(memberPassFingerprint(noStaff), memberPassFingerprint(plain));
    assert.notEqual(memberPassFingerprint(staff), memberPassFingerprint(plain));
  });
});

describe("pass.json de Apple Wallet", () => {
  const data = toMemberPassData(user(), "code12345", "https://api.underc0de.net");

  it("tipo generic con los campos y el QR de la credencial", () => {
    const pass: any = buildApplePassJson(data, identity);
    assert.equal(pass.formatVersion, 1);
    assert.equal(pass.passTypeIdentifier, identity.passTypeIdentifier);
    assert.equal(pass.teamIdentifier, identity.teamIdentifier);
    assert.equal(pass.serialNumber, "SERIAL-1");
    assert.equal(pass.sharingProhibited, true);
    assert.deepEqual(pass.barcodes, [
      {
        format: "PKBarcodeFormatQR",
        message: "https://api.underc0de.net/connect/code12345",
        messageEncoding: "iso-8859-1",
      },
    ]);
    assert.equal(fields(pass, "headerFields").level.value, "FREE");
    assert.equal(fields(pass, "primaryFields").name.value, "Juan Pérez");
    assert.equal(fields(pass, "secondaryFields").username.value, "@dinno");
    const since = fields(pass, "secondaryFields").memberSince;
    assert.equal(since.value, "2024-03-15T12:00:00.000Z");
    assert.equal(since.dateStyle, "PKDateStyleMedium");
    assert.equal(fields(pass, "auxiliaryFields").memberNumber.value, "#1234");
    assert.equal(pass.backgroundColor, PASS_COLORS.free.backgroundColor);
  });

  it("PRO cambia el nivel y los colores, y avisa el cambio", () => {
    const pro: any = buildApplePassJson({ ...data, isPro: true }, identity);
    const level = fields(pro, "headerFields").level;
    assert.equal(level.value, "PRO");
    assert.match(level.changeMessage, /%@/);
    assert.equal(pro.labelColor, PASS_COLORS.pro.labelColor);
  });

  it("staff: STAFF en el encabezado y un agradecimiento atrás; sin staff, nada", () => {
    const staff: any = buildApplePassJson({ ...data, isStaff: true }, identity);
    assert.equal(fields(staff, "headerFields").staff.value, "STAFF");
    assert.equal(fields(staff, "headerFields").level.value, "FREE");
    assert.ok(fields(staff, "backFields").staff);
    const labels = [...staff.generic.headerFields, ...staff.generic.backFields].map((f: any) => f.label);
    for (const label of labels) assert.ok(PASS_LOCALIZATIONS.en[label], `falta traducción: ${label}`);
    assert.ok(PASS_LOCALIZATIONS.en[fields(staff, "backFields").staff.value]);
    const plain: any = buildApplePassJson(data, identity);
    assert.equal(fields(plain, "headerFields").staff, undefined);
    assert.equal(fields(plain, "backFields").staff, undefined);
  });

  it("sin n.º de miembro no muestra el campo", () => {
    const pass: any = buildApplePassJson({ ...data, memberNumber: null }, identity);
    assert.deepEqual(pass.generic.auxiliaryFields, []);
  });

  it("webServiceURL y authenticationToken solo si las actualizaciones están activas", () => {
    const off: any = buildApplePassJson(data, { ...identity, webServiceURL: null, authenticationToken: "t" });
    assert.equal(off.webServiceURL, undefined);
    assert.equal(off.authenticationToken, undefined);
    const on: any = buildApplePassJson(data, {
      ...identity,
      webServiceURL: "https://api.underc0de.net/api/v1/wallet/passkit",
      authenticationToken: "a".repeat(48),
    });
    assert.equal(on.webServiceURL, "https://api.underc0de.net/api/v1/wallet/passkit");
    assert.equal(on.authenticationToken, "a".repeat(48));
  });

  it("todas las etiquetas tienen traducción al inglés y identidad en castellano", () => {
    const pass: any = buildApplePassJson(data, identity);
    const labels = Object.values(pass.generic)
      .flat()
      .map((f: any) => f.label);
    for (const label of [...labels, pass.description]) {
      assert.ok(PASS_LOCALIZATIONS.en[label], `falta traducción: ${label}`);
      assert.equal(PASS_LOCALIZATIONS.es[label], label);
    }
  });
});

describe("configuración por variables de entorno", () => {
  const appleEnv = {
    APPLE_WALLET_PASS_TYPE_ID: "pass.test",
    APPLE_WALLET_TEAM_ID: "L7LZDTDRPZ",
    APPLE_WALLET_CERT_PATH: "/x/cert.pem",
    APPLE_WALLET_KEY_PATH: "/x/key.pem",
    APPLE_WALLET_WWDR_PATH: "/x/wwdr.pem",
    PUBLIC_BASE_URL: "https://api.underc0de.net/api/v1/",
  };

  it("lista lo que falta", () => {
    const r = readAppleWalletConfig({ APPLE_WALLET_TEAM_ID: "L7LZDTDRPZ" });
    assert.equal(r.ok, false);
    assert.deepEqual(!r.ok && r.missing, [
      "APPLE_WALLET_PASS_TYPE_ID",
      "APPLE_WALLET_CERT_PATH",
      "APPLE_WALLET_KEY_PATH",
      "APPLE_WALLET_WWDR_PATH",
      "PUBLIC_BASE_URL",
    ]);
    const g = readGoogleWalletConfig({});
    assert.equal(g.ok, false);
  });

  it("normaliza la URL pública y deja las actualizaciones detrás del flag", () => {
    const off = readAppleWalletConfig(appleEnv);
    assert.ok(off.ok);
    assert.equal(off.ok && off.config.publicBaseUrl, "https://api.underc0de.net");
    assert.equal(off.ok && off.config.webServiceURL, null);
    const on = readAppleWalletConfig({ ...appleEnv, APPLE_WALLET_UPDATES_ENABLED: "true" });
    assert.equal(on.ok && on.config.webServiceURL, "https://api.underc0de.net/api/v1/wallet/passkit");
    // Sin HTTPS no se activa (Wallet no acepta web services en HTTP).
    const http = readAppleWalletConfig({
      ...appleEnv,
      PUBLIC_BASE_URL: "http://localhost:3002",
      APPLE_WALLET_UPDATES_ENABLED: "true",
    });
    assert.equal(http.ok && http.config.updatesEnabled, false);
  });
});

/** Certificados de prueba generados en el momento (nunca los reales). */
const testCertificates = () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keyPem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const forgeKey = forge.pki.privateKeyFromPem(keyPem);
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.setRsaPublicKey(forgeKey.n, forgeKey.e);
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 3_600_000);
  const attrs = [{ name: "commonName", value: "Pass Type ID: pass.test.underc0de" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(forgeKey, forge.md.sha256.create());
  const certPem = forge.pki.certificateToPem(cert);
  return {
    wwdr: Buffer.from(certPem),
    signerCert: Buffer.from(certPem),
    signerKey: Buffer.from(keyPem),
  };
};

// PNG 1x1 válido para el ícono del modelo.
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

describe("firma del .pkpass", () => {
  it("genera un zip con pass.json, manifest, firma y traducciones", () => {
    const data = toMemberPassData(user(), "code12345", "https://api.underc0de.net");
    const buffer = signApplePass(
      buildApplePassJson(data, identity),
      { "icon.png": PNG_1PX, "logo.png": PNG_1PX },
      testCertificates()
    );
    assert.equal(buffer.subarray(0, 2).toString("latin1"), "PK");
    const text = buffer.toString("latin1");
    for (const name of [
      "pass.json",
      "manifest.json",
      "signature",
      "icon.png",
      "en.lproj/pass.strings",
      "es.lproj/pass.strings",
    ]) {
      assert.ok(text.includes(name), `falta ${name} en el .pkpass`);
    }
    assert.ok(text.includes("SERIAL-1"));
    assert.ok(text.includes("https://api.underc0de.net/connect/code12345"));
  });

  it("con una clave ilegible responde UC-WAL-003", () => {
    const certs = testCertificates();
    assert.throws(
      () =>
        signApplePass(
          buildApplePassJson(toMemberPassData(user(), "c0de1234", "https://x.test"), identity),
          { "icon.png": PNG_1PX },
          { ...certs, signerKey: Buffer.from("no es una clave") }
        ),
      (e: any) => e.code === "UC-WAL-003" && e.status === 500
    );
  });
});
