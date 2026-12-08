import { OAuth2Client } from "google-auth-library";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import {
  ISocialTokenVerifier,
  SocialAuthError,
  VerifiedSocialIdentity,
} from "../../core/domain/socialAuth.js";

/**
 * Verifica el ID token de Google Sign-In (firma con las claves de Google,
 * emisor accounts.google.com y vencimiento, vía google-auth-library). La
 * audiencia tiene que ser uno de nuestros client IDs: con webClientId en la
 * app, el token viene con aud = client ID web.
 */
export const GoogleTokenVerifier = (audiences: string[]): ISocialTokenVerifier => {
  const client = new OAuth2Client();
  return {
    async verify(idToken): Promise<VerifiedSocialIdentity> {
      if (audiences.length === 0) {
        throw new SocialAuthError(ERROR_CODES.SSO_DISABLED, "Google no está configurado.", 404);
      }
      let payload;
      try {
        const ticket = await client.verifyIdToken({ idToken, audience: audiences });
        payload = ticket.getPayload();
      } catch {
        throw new SocialAuthError(ERROR_CODES.SSO_INVALID_TOKEN, "El token de Google no es válido.", 401);
      }
      if (!payload?.sub) {
        throw new SocialAuthError(ERROR_CODES.SSO_INVALID_TOKEN, "El token de Google no es válido.", 401);
      }
      return {
        provider: "google",
        subject: payload.sub,
        email: payload.email ?? null,
        emailVerified: payload.email_verified === true,
        givenName: payload.given_name ?? null,
        familyName: payload.family_name ?? null,
        picture: payload.picture ?? null,
      };
    },
  };
};
