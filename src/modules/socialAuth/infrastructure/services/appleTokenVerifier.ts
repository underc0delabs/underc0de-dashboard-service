import axios from "axios";
import crypto, { KeyObject } from "crypto";
import { createJwksKeyStore, JwksFetcher } from "./jwksKeyStore.js";
import jwt from "jsonwebtoken";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import {
  ISocialTokenVerifier,
  SocialAuthError,
  VerifiedSocialIdentity,
} from "../../core/domain/socialAuth.js";

export const APPLE_ISSUER = "https://appleid.apple.com";
export const APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys";

export type AppleKeyFetcher = JwksFetcher;

/** Claves públicas de Apple (JWKS), con la caché de jwksKeyStore. */
export const createAppleKeyStore = createJwksKeyStore;

const defaultFetchAppleKeys: AppleKeyFetcher = async () => {
  const { data } = await axios.get(APPLE_JWKS_URL, { timeout: 5000 });
  return Array.isArray(data?.keys) ? data.keys : [];
};

const sha256Hex = (value: string) =>
  crypto.createHash("sha256").update(value, "utf8").digest("hex");

const invalid = () =>
  new SocialAuthError(ERROR_CODES.SSO_INVALID_TOKEN, "El token de Apple no es válido.", 401);

/**
 * Verifica el identity token de Sign in with Apple: firma RS256 con las claves
 * de Apple (JWKS), emisor https://appleid.apple.com, audiencia = bundle ID de la
 * app (o Service ID) y vencimiento. El nonce es obligatorio: el token tiene que
 * traer el SHA-256 del que manda la app (así lo arma
 * @invertase/react-native-apple-authentication).
 */
export const AppleTokenVerifier = (
  audiences: string[],
  fetchKeys: AppleKeyFetcher = defaultFetchAppleKeys,
): ISocialTokenVerifier => {
  const getKey = createAppleKeyStore(fetchKeys);
  return {
    async verify(idToken, options): Promise<VerifiedSocialIdentity> {
      if (audiences.length === 0) {
        throw new SocialAuthError(ERROR_CODES.SSO_DISABLED, "Apple no está configurado.", 404);
      }
      const decoded = jwt.decode(idToken, { complete: true });
      const kid = decoded && typeof decoded === "object" ? decoded.header?.kid : undefined;
      if (!kid || decoded?.header?.alg !== "RS256") throw invalid();

      let key: KeyObject | null;
      try {
        key = await getKey(kid);
      } catch (error) {
        console.error("[AppleSignIn] No se pudieron leer las claves de Apple:", (error as Error)?.message);
        throw new SocialAuthError(
          ERROR_CODES.SSO_PROVIDER_UNAVAILABLE,
          "No pudimos verificar tu cuenta de Apple. Probá en un rato.",
          503,
        );
      }
      if (!key) throw invalid();

      let payload: any;
      try {
        payload = jwt.verify(idToken, key, {
          algorithms: ["RS256"],
          issuer: APPLE_ISSUER,
          audience: audiences as [string, ...string[]],
        });
      } catch {
        throw invalid();
      }
      if (!payload?.sub) throw invalid();

      // La app siempre manda el nonce (la librería lo genera y Apple pone su
      // SHA-256 en el token): sin él, un token de Apple filtrado o de otro
      // flujo se podría reusar mientras no venza.
      const rawNonce = typeof options?.nonce === "string" ? options.nonce : "";
      const tokenNonce = typeof payload.nonce === "string" ? payload.nonce : "";
      if (!rawNonce || !tokenNonce || rawNonce.length > 512) throw invalid();
      const expected = Buffer.from(sha256Hex(rawNonce), "utf8");
      const actual = Buffer.from(tokenNonce, "utf8");
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        throw invalid();
      }
      return {
        provider: "apple",
        subject: String(payload.sub),
        email: typeof payload.email === "string" ? payload.email : null,
        // Apple lo manda como boolean o como string "true".
        emailVerified: payload.email_verified === true || payload.email_verified === "true",
        givenName: null,
        familyName: null,
        picture: null,
      };
    },
  };
};
