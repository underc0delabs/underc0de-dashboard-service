import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { AppleTokenVerifier, APPLE_ISSUER } from "./appleTokenVerifier.js";
import { createForumTokenIssuer } from "./forumTokenIssuer.js";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as any), kid: "k1", alg: "RS256", use: "sig" };

const appleToken = (claims: Record<string, unknown> = {}, kid = "k1") =>
  jwt.sign(
    {
      iss: APPLE_ISSUER,
      aud: "com.underc0de.org",
      sub: "apple-sub",
      email: "x@privaterelay.appleid.com",
      email_verified: "true",
      ...claims,
    },
    privateKey,
    { algorithm: "RS256", keyid: kid, ...("exp" in claims ? {} : { expiresIn: 600 }) },
  );

const sha256 = (v: string) => crypto.createHash("sha256").update(v).digest("hex");

describe("AppleTokenVerifier", () => {
  let fetches = 0;
  const verifier = AppleTokenVerifier(["com.underc0de.org"], async () => {
    fetches += 1;
    return [jwk];
  });

  it("acepta un token firmado por Apple para nuestra app", async () => {
    const identity = await verifier.verify(appleToken());
    assert.equal(identity.provider, "apple");
    assert.equal(identity.subject, "apple-sub");
    assert.equal(identity.email, "x@privaterelay.appleid.com");
    assert.equal(identity.emailVerified, true);
  });

  it("cachea las claves", async () => {
    const before = fetches;
    await verifier.verify(appleToken());
    assert.equal(fetches, before);
  });

  it("rechaza otra audiencia, otro emisor, vencido o firma ajena", async () => {
    const isInvalid = (e: any) => e.code === "UC-SSO-002";
    await assert.rejects(verifier.verify(appleToken({ aud: "com.otra.app" })), isInvalid);
    await assert.rejects(verifier.verify(appleToken({ iss: "https://evil" })), isInvalid);
    await assert.rejects(
      verifier.verify(appleToken({ exp: Math.floor(Date.now() / 1000) - 10 })),
      isInvalid,
    );
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const forged = jwt.sign({ iss: APPLE_ISSUER, aud: "com.underc0de.org", sub: "x" }, other, {
      algorithm: "RS256",
      keyid: "k1",
    });
    await assert.rejects(verifier.verify(forged), isInvalid);
    await assert.rejects(verifier.verify(appleToken({}, "desconocida")), isInvalid);
    const hs = jwt.sign({ iss: APPLE_ISSUER, aud: "com.underc0de.org", sub: "x" }, "secreto");
    await assert.rejects(verifier.verify(hs), isInvalid);
  });

  it("verifica el nonce (SHA-256 del original)", async () => {
    const token = appleToken({ nonce: sha256("abc") });
    const ok = await verifier.verify(token, { nonce: "abc" });
    assert.equal(ok.subject, "apple-sub");
    await assert.rejects(verifier.verify(token, { nonce: "otro" }), (e: any) => e.code === "UC-SSO-002");
    await assert.rejects(verifier.verify(token), (e: any) => e.code === "UC-SSO-002");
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
