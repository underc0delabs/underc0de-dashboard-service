import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { AppleTokenVerifier, APPLE_ISSUER } from "./appleTokenVerifier.js";
import { createForumTokenIssuer } from "./forumTokenIssuer.js";
import { createForumSessionVerifier } from "./forumSessionVerifier.js";
import { GoogleTokenVerifier } from "./googleTokenVerifier.js";
import {
  createRegistrationProofIssuer,
  deriveProofKey,
  PROOF_AUDIENCE,
  PROOF_ISSUER,
} from "./ssoRegistrationProof.js";
import { isForumEmailVerified } from "../../core/domain/socialAuth.js";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as any), kid: "k1", alg: "RS256", use: "sig" };

const sha256 = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
const NONCE = { nonce: "n0nce" };

const appleToken = (claims: Record<string, unknown> = {}, kid = "k1") =>
  jwt.sign(
    {
      iss: APPLE_ISSUER,
      aud: "com.underc0de.org",
      sub: "apple-sub",
      email: "x@privaterelay.appleid.com",
      email_verified: "true",
      nonce: sha256("n0nce"),
      ...claims,
    },
    privateKey,
    { algorithm: "RS256", keyid: kid, ...("exp" in claims ? {} : { expiresIn: 600 }) },
  );


describe("AppleTokenVerifier", () => {
  let fetches = 0;
  const verifier = AppleTokenVerifier(["com.underc0de.org"], async () => {
    fetches += 1;
    return [jwk];
  });

  it("acepta un token firmado por Apple para nuestra app", async () => {
    const identity = await verifier.verify(appleToken(), NONCE);
    assert.equal(identity.provider, "apple");
    assert.equal(identity.subject, "apple-sub");
    assert.equal(identity.email, "x@privaterelay.appleid.com");
    assert.equal(identity.emailVerified, true);
  });

  it("cachea las claves", async () => {
    const before = fetches;
    await verifier.verify(appleToken(), NONCE);
    assert.equal(fetches, before);
  });

  it("rechaza otra audiencia, otro emisor, vencido o firma ajena", async () => {
    const isInvalid = (e: any) => e.code === "UC-SSO-002";
    await assert.rejects(verifier.verify(appleToken({ aud: "com.otra.app" }), NONCE), isInvalid);
    await assert.rejects(verifier.verify(appleToken({ iss: "https://evil" }), NONCE), isInvalid);
    await assert.rejects(
      verifier.verify(appleToken({ exp: Math.floor(Date.now() / 1000) - 10 }), NONCE),
      isInvalid,
    );
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const forged = jwt.sign({ iss: APPLE_ISSUER, aud: "com.underc0de.org", sub: "x" }, other, {
      algorithm: "RS256",
      keyid: "k1",
    });
    await assert.rejects(verifier.verify(forged, NONCE), isInvalid);
    await assert.rejects(verifier.verify(appleToken({}, "desconocida"), NONCE), isInvalid);
    const hs = jwt.sign({ iss: APPLE_ISSUER, aud: "com.underc0de.org", sub: "x" }, "secreto");
    await assert.rejects(verifier.verify(hs, NONCE), isInvalid);
  });

  it("verifica el nonce (SHA-256 del original)", async () => {
    const token = appleToken({ nonce: sha256("abc") });
    const ok = await verifier.verify(token, { nonce: "abc" });
    assert.equal(ok.subject, "apple-sub");
    await assert.rejects(verifier.verify(token, { nonce: "otro" }), (e: any) => e.code === "UC-SSO-002");
    await assert.rejects(verifier.verify(token), (e: any) => e.code === "UC-SSO-002");
    // El nonce es obligatorio: un token sin nonce no entra aunque la app no mande ninguno.
    await assert.rejects(verifier.verify(appleToken({ nonce: undefined })), (e: any) => e.code === "UC-SSO-002");
    // Solo vale el SHA-256: el nonce en claro dentro del token no alcanza.
    await assert.rejects(verifier.verify(appleToken({ nonce: "abc" }), { nonce: "abc" }), (e: any) => e.code === "UC-SSO-002");
  });

  it("kid desconocido no hace pedir el JWKS en cada pedido", async () => {
    let calls = 0;
    const v = AppleTokenVerifier(["com.underc0de.org"], async () => {
      calls += 1;
      return [jwk];
    });
    await v.verify(appleToken(), NONCE);
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(v.verify(appleToken({}, `kid-${i}`), NONCE));
    }
    assert.equal(calls, 1);
  });

  it("JWKS caído: 503 UC-SSO-008", async () => {
    const v = AppleTokenVerifier(["com.underc0de.org"], async () => {
      throw new Error("ETIMEDOUT");
    });
    await assert.rejects(v.verify(appleToken(), NONCE), (e: any) => e.code === "UC-SSO-008" && e.status === 503);
  });
});

describe("GoogleTokenVerifier (JWKS simulado)", () => {
  const AUD = "web-client.apps.googleusercontent.com";
  const googleToken = (claims: Record<string, unknown> = {}, key = privateKey, kid = "k1") =>
    jwt.sign(
      {
        iss: "https://accounts.google.com",
        aud: AUD,
        azp: "android-client.apps.googleusercontent.com",
        sub: "g-sub",
        email: "ana@gmail.com",
        email_verified: true,
        given_name: "Ana",
        family_name: "Pérez",
        picture: "https://lh3.googleusercontent.com/a/x",
        ...claims,
      },
      key,
      { algorithm: "RS256", keyid: kid, ...("exp" in claims ? {} : { expiresIn: 600 }) },
    );
  const verifier = GoogleTokenVerifier([AUD], async () => [jwk]);
  const isInvalid = (e: any) => e.code === "UC-SSO-002" && e.status === 401;

  it("acepta un token de Google para nuestro client ID", async () => {
    const id = await verifier.verify(googleToken());
    assert.equal(id.provider, "google");
    assert.equal(id.subject, "g-sub");
    assert.equal(id.email, "ana@gmail.com");
    assert.equal(id.emailVerified, true);
    assert.equal(id.givenName, "Ana");
    // emisor sin https también es válido
    await verifier.verify(googleToken({ iss: "accounts.google.com" }));
  });

  it("email_verified ausente o false: no verificado", async () => {
    assert.equal((await verifier.verify(googleToken({ email_verified: false }))).emailVerified, false);
    assert.equal((await verifier.verify(googleToken({ email_verified: undefined }))).emailVerified, false);
  });

  it("rechaza otra audiencia, otro emisor, vencido, firma ajena, alg none/HS256 y sin sub", async () => {
    await assert.rejects(verifier.verify(googleToken({ aud: "otro.apps.googleusercontent.com" })), isInvalid);
    await assert.rejects(verifier.verify(googleToken({ iss: "https://evil.example" })), isInvalid);
    await assert.rejects(verifier.verify(googleToken({ exp: Math.floor(Date.now() / 1000) - 10 })), isInvalid);
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    await assert.rejects(verifier.verify(googleToken({}, other)), isInvalid);
    await assert.rejects(verifier.verify(googleToken({ sub: undefined })), isInvalid);
    const hs = jwt.sign({ iss: "accounts.google.com", aud: AUD, sub: "x" }, "secreto", { keyid: "k1" });
    await assert.rejects(verifier.verify(hs), isInvalid);
    const none = jwt.sign({ iss: "accounts.google.com", aud: AUD, sub: "x" }, "", { algorithm: "none" as any });
    await assert.rejects(verifier.verify(none), isInvalid);
    await assert.rejects(verifier.verify("no-es-un-jwt"), isInvalid);
  });

  it("sin client IDs configurados: UC-SSO-001", async () => {
    await assert.rejects(GoogleTokenVerifier([], async () => [jwk]).verify(googleToken()), (e: any) => e.code === "UC-SSO-001");
  });
});

describe("createRegistrationProofIssuer", () => {
  it("firma con una clave derivada: no sirve como sesión del foro ni al revés", () => {
    const issue = createRegistrationProofIssuer("secreto-del-foro", () => 1_700_000_000_000);
    const proof = issue({ email: " Ana@Gmail.com ", provider: "google" });
    // Con el secreto del foro tal cual, NO verifica (no es una sesión válida).
    assert.throws(() => jwt.verify(proof, "secreto-del-foro", { clockTimestamp: 1_700_000_010 }));
    const decoded: any = jwt.verify(proof, deriveProofKey("secreto-del-foro"), {
      algorithms: ["HS256"],
      issuer: PROOF_ISSUER,
      audience: PROOF_AUDIENCE,
      clockTimestamp: 1_700_000_010,
    });
    assert.equal(decoded.email, "ana@gmail.com");
    assert.equal(decoded.typ, "sso_register");
    assert.equal(decoded.exp - decoded.iat, 15 * 60);
    assert.equal(decoded.data, undefined);
  });

  it("vector fijo de la clave derivada (api-foro tiene que dar lo mismo)", () => {
    // Mismo vector que api-foro/tests/sso_proof_test.php.
    assert.equal(
      deriveProofKey("test-secret-123").toString("hex"),
      "54772a8c3b32e050af85e69715d65e3f06745c173ac1b98869749d5e40c60af8",
    );
  });
});

describe("createForumSessionVerifier", () => {
  const now = 1_700_000_000_000;
  const session = (claims: Record<string, unknown>, secret = "secreto-del-foro") =>
    jwt.sign(
      { iss: "smfApi", aud: "smfApiClient", iat: now / 1000 - 60, data: { id_member: "77" }, ...claims },
      secret,
      { algorithm: "HS256" },
    );
  const verify = createForumSessionVerifier("secreto-del-foro", 15 * 60, () => now);

  it("acepta un login recién hecho y devuelve el miembro", () => {
    assert.deepEqual(verify(session({})), { idMember: 77 });
  });

  it("rechaza viejo, futuro, otro secreto, otro emisor/audiencia, sin miembro y la prueba de alta", () => {
    assert.equal(verify(session({ iat: now / 1000 - 16 * 60 })), null);
    assert.equal(verify(session({ iat: now / 1000 + 3600 })), null);
    assert.equal(verify(session({}, "otro")), null);
    assert.equal(verify(session({ iss: "x" })), null);
    assert.equal(verify(session({ aud: "x" })), null);
    assert.equal(verify(session({ data: {} })), null);
    assert.equal(verify(session({ data: { id_member: "abc" } })), null);
    const proof = createRegistrationProofIssuer("secreto-del-foro", () => now)({ email: "a@b.c", provider: "google" });
    assert.equal(verify(proof), null);
    assert.equal(verify(""), null);
  });
});

describe("isForumEmailVerified", () => {
  it("sin registro de api-foro (alta web, cuenta vieja): NO probado", () => {
    assert.equal(isForumEmailVerified("a@b.com", null), false);
    assert.equal(isForumEmailVerified("a@b.com", null, { registeredAt: 1_700_000_000 }), false);
  });
  it("sin registro, con trustSince (foro con activación por email desde esa fecha)", () => {
    assert.equal(isForumEmailVerified("a@b.com", null, { registeredAt: 1_700_000_000, trustSince: 1_600_000_000 }), true);
    assert.equal(isForumEmailVerified("a@b.com", null, { registeredAt: 1_500_000_000, trustSince: 1_600_000_000 }), false);
    assert.equal(isForumEmailVerified("a@b.com", null, { registeredAt: 0, trustSince: 1_600_000_000 }), false);
  });
  it("registro de api-foro: solo si está verificado y es el mismo email de hoy", () => {
    assert.equal(isForumEmailVerified("a@b.com", { email: "A@B.com", verified: true }), true);
    assert.equal(isForumEmailVerified("a@b.com", { email: "a@b.com", verified: false }), false);
    assert.equal(isForumEmailVerified("nuevo@b.com", { email: "a@b.com", verified: true }), false);
  });
});

describe("createForumTokenIssuer", () => {
  it("emite un token con el formato de api-foro, firmado con el secreto del foro", async () => {
    const issue = createForumTokenIssuer("secreto-de-prueba", 30, () => 1_700_000_000_000);
    const token = await issue({
      idMember: 77,
      memberName: "ana_h4x",
      realName: "Ana",
      email: "ana@gmail.com",
      isActivated: 1,
      avatar: null,
    });
    const decoded: any = jwt.verify(token, "secreto-de-prueba", {
      algorithms: ["HS256"],
      clockTimestamp: 1_700_000_100,
    });
    assert.equal(decoded.iss, "smfApi");
    assert.equal(decoded.aud, "smfApiClient");
    assert.equal(decoded.exp - decoded.iat, 30 * 24 * 60 * 60);
    assert.deepEqual(decoded.data, {
      id_member: "77",
      member_name: "ana_h4x",
      real_name: "Ana",
      email: "ana@gmail.com",
    });
  });

  it("falla sin secreto", async () => {
    await assert.rejects(
      createForumTokenIssuer("", 30)({} as any),
      /FORUM_JWT_SECRET/,
    );
  });
});
