import crypto from "crypto";
import jwt from "jsonwebtoken";
import type { SocialProvider } from "../../core/domain/socialAuth.js";

/**
 * Prueba firmada de "este email ya lo verificó Google/Apple", para que api-foro
 * marque como verificado el email de una cuenta creada desde el login social
 * (api-foro?action=register con `sso_proof`).
 *
 * Clave: HMAC-SHA256(FORUM_JWT_SECRET, PROOF_KEY_LABEL). Es derivada a
 * propósito: firmada con el secreto del foro tal cual, la prueba sería un JWT
 * válido para api-foro y para el validador de este backend (que aceptan
 * cualquier JWT con ese secreto). Con la clave derivada no sirve como sesión,
 * y una sesión del foro no sirve como prueba. api-foro deriva la misma clave
 * (core/ssoProof.php).
 */
export const PROOF_KEY_LABEL = "underc0de:sso-register-proof:v1";
export const PROOF_ISSUER = "underc0de-sso";
export const PROOF_AUDIENCE = "smfApiRegister";
export const PROOF_TYPE = "sso_register";
export const PROOF_TTL_SECONDS = 15 * 60;

export const deriveProofKey = (forumSecret: string): Buffer =>
  crypto.createHmac("sha256", forumSecret).update(PROOF_KEY_LABEL, "utf8").digest();

export const createRegistrationProofIssuer =
  (forumSecret: string, now: () => number = () => Date.now()) =>
  (input: { email: string; provider: SocialProvider }): string => {
    if (!forumSecret?.trim()) {
      throw new Error("FORUM_JWT_SECRET no configurado");
    }
    const iat = Math.floor(now() / 1000);
    return jwt.sign(
      {
        iss: PROOF_ISSUER,
        aud: PROOF_AUDIENCE,
        typ: PROOF_TYPE,
        iat,
        nbf: iat,
        exp: iat + PROOF_TTL_SECONDS,
        email: input.email.trim().toLowerCase(),
        provider: input.provider,
      },
      deriveProofKey(forumSecret),
      { algorithm: "HS256" },
    );
  };
