import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import jwt from "jsonwebtoken";
import {
  buildGenericClass,
  buildGenericObject,
  buildSaveJwtClaims,
  GOOGLE_WALLET_SAVE_URL,
  googleClassId,
  googleObjectId,
  parseServiceAccount,
  signSaveToWalletUrl,
} from "./googleWalletPass.js";
import { toMemberPassData } from "./memberPass.js";

/** Service account de prueba con una clave RSA generada en el test. */
const testAccount = () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    account: {
      client_email: "wallet-test@example-project.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      private_key_id: "test-kid",
    },
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
};

const ids = { issuerId: "3388000000012345678", classSuffix: "underc0de_member" };
const data = toMemberPassData(
  {
    id: 42,
    username: "dinno",
    fullName: "Juan Pérez",
    vip: true,
    createdAt: "2023-01-02T00:00:00.000Z",
    forumUserId: "555",
  },
  "code12345",
  "https://api.underc0de.net"
);

const module = (object: any, id: string) =>
  object.textModulesData.find((m: any) => m.id === id);

describe("objeto genérico de Google Wallet", () => {
  it("ids con el issuer: una clase, un objeto por usuario", () => {
    assert.equal(googleClassId(ids), "3388000000012345678.underc0de_member");
    assert.equal(googleObjectId(ids, 42), "3388000000012345678.underc0de_member-u42");
  });

  it("lleva nombre, nivel, usuario, miembro desde y el QR de la credencial", () => {
    const object: any = buildGenericObject(data, ids, "https://api.underc0de.net/wallet/logo.png");
    assert.equal(object.classId, googleClassId(ids));
    assert.equal(object.state, "ACTIVE");
    assert.equal(object.header.defaultValue.value, "Juan Pérez");
    assert.equal(object.subheader.defaultValue.value, "Miembro PRO");
    assert.equal(object.subheader.translatedValues[0].value, "PRO member");
    assert.deepEqual(object.barcode, {
      type: "QR_CODE",
      value: "https://api.underc0de.net/connect/code12345",
      alternateText: "@dinno",
    });
    assert.equal(module(object, "level").body, "PRO");
    assert.equal(module(object, "member_since").body, "02/01/2023");
    assert.equal(module(object, "username").body, "@dinno");
    assert.equal(module(object, "member_number").body, "#555");
    assert.equal(object.logo.sourceUri.uri, "https://api.underc0de.net/wallet/logo.png");
  });

  it("FREE usa otro color y otro subtítulo", () => {
    const object: any = buildGenericObject({ ...data, isPro: false }, ids, "https://x/logo.png");
    assert.equal(module(object, "level").body, "FREE");
    assert.equal(object.subheader.defaultValue.value, "Miembro");
    assert.notEqual(
      object.hexBackgroundColor,
      (buildGenericObject(data, ids, "https://x/logo.png") as any).hexBackgroundColor
    );
  });

  it("staff: STAFF en el subtítulo y en un módulo; sin staff, como siempre", () => {
    const staff: any = buildGenericObject({ ...data, isStaff: true }, ids, "https://x/logo.png");
    assert.match(staff.subheader.defaultValue.value, /^STAFF · Miembro/);
    assert.match(staff.subheader.translatedValues[0].value, /^STAFF · /);
    assert.equal(module(staff, "staff").body, "STAFF");
    const plain: any = buildGenericObject({ ...data, isStaff: false }, ids, "https://x/logo.png");
    assert.doesNotMatch(plain.subheader.defaultValue.value, /STAFF/);
    assert.equal(plain.textModulesData.some((m: any) => m.id === "staff"), false);
  });

  it("la clase muestra en el frente los módulos del objeto", () => {
    const cls: any = buildGenericClass(ids);
    const paths = JSON.stringify(cls.classTemplateInfo);
    for (const id of ["level", "member_since", "username", "member_number"]) {
      assert.ok(paths.includes(`object.textModulesData['${id}']`), id);
    }
  });
});

describe("JWT Save to Google Wallet", () => {
  it("claims: iss = service account, aud google, typ savetowallet, objeto adentro", () => {
    const { account } = testAccount();
    const object = buildGenericObject(data, ids, "https://x/logo.png");
    const claims: any = buildSaveJwtClaims({
      serviceAccount: account,
      object,
      origins: ["https://underc0de.org"],
      now: new Date("2026-01-01T00:00:00Z"),
    });
    assert.equal(claims.iss, account.client_email);
    assert.equal(claims.aud, "google");
    assert.equal(claims.typ, "savetowallet");
    assert.equal(claims.iat, 1767225600);
    assert.deepEqual(claims.origins, ["https://underc0de.org"]);
    assert.deepEqual(claims.payload.genericObjects, [object]);
    assert.equal(claims.payload.genericClasses, undefined);
  });

  it("si la clase no se pudo crear por API, viaja en el JWT", () => {
    const { account } = testAccount();
    const claims: any = buildSaveJwtClaims({
      serviceAccount: account,
      object: buildGenericObject(data, ids, "https://x/logo.png"),
      genericClass: buildGenericClass(ids),
    });
    assert.equal(claims.payload.genericClasses[0].id, googleClassId(ids));
  });

  it("firma RS256 con la clave de la service account y arma la URL", () => {
    const { account, publicKey } = testAccount();
    const url = signSaveToWalletUrl({
      serviceAccount: account,
      object: buildGenericObject(data, ids, "https://x/logo.png"),
    });
    assert.ok(url.startsWith(GOOGLE_WALLET_SAVE_URL));
    const token = url.slice(GOOGLE_WALLET_SAVE_URL.length);
    const decoded: any = jwt.verify(token, publicKey, { algorithms: ["RS256"], audience: "google" });
    assert.equal(decoded.payload.genericObjects[0].id, googleObjectId(ids, 42));
    const header: any = jwt.decode(token, { complete: true })?.header;
    assert.equal(header.alg, "RS256");
    assert.equal(header.kid, "test-kid");
    // Otra clave no lo valida.
    assert.throws(() => jwt.verify(token, testAccount().publicKey, { algorithms: ["RS256"] }));
  });

  it("rechaza una service account sin clave privada", () => {
    assert.throws(() => parseServiceAccount(JSON.stringify({ client_email: "x@y" })));
    assert.throws(() => parseServiceAccount("no es json"));
  });
});
