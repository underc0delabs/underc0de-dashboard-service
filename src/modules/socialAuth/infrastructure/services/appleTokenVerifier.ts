import axios from "axios";
import crypto, { KeyObject } from "crypto";
import jwt from "jsonwebtoken";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import {
  ISocialTokenVerifier,
  SocialAuthError,
  VerifiedSocialIdentity,
} from "../../core/domain/socialAuth.js";

export const APPLE_ISSUER = "https://appleid.apple.com";
export const APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys";

type AppleJwk = { kid: string; kty: string; alg?: string; n: string; e: string; use?: string };

export type AppleKeyFetcher = () => Promise<AppleJwk[]>;

const JWKS_CACHE_MS = 60 * 60 * 1000;

/**
 * Claves públicas de Apple (JWKS). Se cachean una hora y se vuelven a pedir si
 * llega un `kid` desconocido (Apple rota las claves).
 */
export const createAppleKeyStore = (fetchKeys: AppleKeyFetcher) => {
  let cache: { keys: Map<string, KeyObject>; at: number } | null = null;

  const load = async (): Promise<Map<string, KeyObject>> => {
    const jwks = await fetchKeys();
    const keys = new Map<string, KeyObject>();
    for (const jwk of jwks) {
      if (jwk?.kty !== "RSA" || !jwk.kid) continue;
      // Node >= 15.12 importa JWK directo (prod corre Node 16): sin jose ni WebCrypto.
      keys.set(jwk.kid, crypto.createPublicKey({ key: jwk as any, format: "jwk" }));
    }
    cache = { keys, at: Date.now() };
    return keys;
  };

  return async (kid: string): Promise<KeyObject | null> => {
    const fresh = cache && Date.now() - cache.at < JWKS_CACHE_MS;
    let keys = fresh ? cache!.keys : await load();
    if (!keys.has(kid) && fresh) {
      keys = await load();
    }
    return keys.get(kid) ?? null;
  };
};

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
 * app (o Service ID) y vencimiento. Si la app mandó un nonce, el token tiene que
 * traer su SHA-256 (así lo arma @invertase/react-native-apple-authentication).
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
          ERROR_CODES.SSO_FORUM_UNAVAILABLE,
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

      const rawNonce = typeof options?.nonce === "string" ? options.nonce : "";
      const tokenNonce = typeof payload.nonce === "string" ? payload.nonce : "";
      if (rawNonce || tokenNonce) {
        if (!rawNonce || !tokenNonce) throw invalid();
        if (tokenNonce !== sha256Hex(rawNonce) && tokenNonce !== rawNonce) throw invalid();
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
