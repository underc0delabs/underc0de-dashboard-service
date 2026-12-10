import axios from "axios";
import { KeyObject } from "crypto";
import jwt from "jsonwebtoken";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import {
  ISocialTokenVerifier,
  SocialAuthError,
  VerifiedSocialIdentity,
} from "../../core/domain/socialAuth.js";
import { createJwksKeyStore, JwksFetcher } from "./jwksKeyStore.js";

export const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"] as const;
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

const defaultFetchGoogleKeys: JwksFetcher = async () => {
  const { data } = await axios.get(GOOGLE_JWKS_URL, { timeout: 5000 });
  return Array.isArray(data?.keys) ? data.keys : [];
};

const invalid = () =>
  new SocialAuthError(ERROR_CODES.SSO_INVALID_TOKEN, "El token de Google no es válido.", 401);

/**
 * Verifica el ID token de Google Sign-In: firma RS256 con las claves de Google
 * (JWKS), emisor accounts.google.com, audiencia = uno de nuestros client IDs
 * (con webClientId en la app, aud = client ID web) y vencimiento. No se exige
 * `azp`: con aud = nuestro client web, Google solo emite el token a las apps
 * registradas en el mismo proyecto (paquete + SHA-1 en Android, bundle en iOS).
 *
 * `email_verified` de Google se respeta tal cual (para cuentas que no son de
 * Gmail, Google verificó el email al crear la cuenta). El vínculo por email
 * además exige que el email del foro esté probado (ver SocialLoginAction).
 */
export const GoogleTokenVerifier = (
  audiences: string[],
  fetchKeys: JwksFetcher = defaultFetchGoogleKeys,
): ISocialTokenVerifier => {
  const getKey = createJwksKeyStore(fetchKeys);
  return {
    async verify(idToken): Promise<VerifiedSocialIdentity> {
      if (audiences.length === 0) {
        throw new SocialAuthError(ERROR_CODES.SSO_DISABLED, "Google no está configurado.", 404);
      }
      const decoded = jwt.decode(idToken, { complete: true });
      const kid = decoded && typeof decoded === "object" ? decoded.header?.kid : undefined;
      if (!kid || decoded?.header?.alg !== "RS256") throw invalid();

      let key: KeyObject | null;
      try {
        key = await getKey(kid);
      } catch (error) {
        console.error("[GoogleSignIn] No se pudieron leer las claves de Google:", (error as Error)?.message);
        throw new SocialAuthError(
          ERROR_CODES.SSO_PROVIDER_UNAVAILABLE,
          "No pudimos verificar tu cuenta de Google. Probá en un rato.",
          503,
        );
      }
      if (!key) throw invalid();

      let payload: any;
      try {
        payload = jwt.verify(idToken, key, {
          algorithms: ["RS256"],
          issuer: [...GOOGLE_ISSUERS],
          audience: audiences as [string, ...string[]],
        });
      } catch {
        throw invalid();
      }
      if (!payload?.sub || typeof payload.sub !== "string") throw invalid();

      return {
        provider: "google",
        subject: payload.sub,
        email: typeof payload.email === "string" ? payload.email : null,
        emailVerified: payload.email_verified === true || payload.email_verified === "true",
        givenName: typeof payload.given_name === "string" ? payload.given_name : null,
        familyName: typeof payload.family_name === "string" ? payload.family_name : null,
        picture: typeof payload.picture === "string" ? payload.picture : null,
      };
    },
  };
};
