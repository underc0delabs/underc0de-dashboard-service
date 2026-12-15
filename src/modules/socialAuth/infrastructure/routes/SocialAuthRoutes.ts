import { Request, Response, Router } from "express";
import configs from "../../../../configs.js";
import { DependencyManager } from "../../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import {
  fetchForumEmailVerification,
  findForumMemberByEmail,
  findForumMemberById,
  isForumDbConfigured,
  isForumMemberBanned,
} from "../../../../helpers/forumSmfDb.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { SaveUserAction } from "../../../users/core/actions/SaveUserAction.js";
import { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { IHashService } from "../../../users/core/services/IHashService.js";
import { SocialLoginAction } from "../../core/actions/SocialLoginAction.js";
import { isSocialProvider, SocialAuthError, SocialProvider } from "../../core/domain/socialAuth.js";
import { AppleTokenVerifier } from "../services/appleTokenVerifier.js";
import { GoogleTokenVerifier } from "../services/googleTokenVerifier.js";
import { createForumTokenIssuer } from "../services/forumTokenIssuer.js";
import { createForumSessionVerifier } from "../services/forumSessionVerifier.js";
import { createRegistrationProofIssuer } from "../services/ssoRegistrationProof.js";
import { SocialIdentityRepository } from "../repository/socialIdentityRepository.js";
import { clientIp } from "../../../../middlewares/clientIp.js";

/**
 * Un proveedor está disponible si está prendido por env, tiene audiencias y el
 * servidor puede entrar al foro (secreto del token y base SMF). La app pregunta
 * esto antes de mostrar los botones: apagar SSO_*_ENABLED los esconde sin
 * publicar otra versión.
 */
export const isSocialProviderEnabled = (provider: SocialProvider): boolean => {
  const sso = configs.sso;
  const forumReady = Boolean(configs.forum_jwt_secret?.trim()) && isForumDbConfigured();
  if (!forumReady) return false;
  if (provider === "google") return sso.google_enabled && sso.google_client_ids.length > 0;
  return sso.apple_enabled && sso.apple_audiences.length > 0;
};

const getSocialAuthRoutes = (dependencyManager: DependencyManager) => {
  const userRepository = dependencyManager.resolve("userRepository") as IUserRepository;
  const hashService = dependencyManager.resolve("hashService") as IHashService;
  const forumSecret = String(configs.forum_jwt_secret ?? "");

  const socialLogin = SocialLoginAction({
    verifiers: {
      google: GoogleTokenVerifier(configs.sso.google_client_ids),
      apple: AppleTokenVerifier(configs.sso.apple_audiences),
    },
    isEnabled: isSocialProviderEnabled,
    forumMembers: {
      findByEmail: findForumMemberByEmail,
      findById: findForumMemberById,
      emailVerification: fetchForumEmailVerification,
      isBanned: isForumMemberBanned,
    },
    identities: SocialIdentityRepository(),
    verifyForumSession: createForumSessionVerifier(forumSecret),
    issueForumToken: createForumTokenIssuer(forumSecret, configs.sso.forum_token_ttl_days),
    issueRegistrationProof: createRegistrationProofIssuer(forumSecret),
    trustForumEmailsSince: configs.sso.forum_email_verified_since,
    userRepository,
    saveUser: SaveUserAction(userRepository, hashService),
  });

  const router = Router();
  const limiter = createSimpleWindowRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    key: (req) => `sso:${clientIp(req)}`,
  });

  router.get("/auth/sso/config", (_req: Request, res: Response) => {
    SuccessResponse(res, 200, "Configuración de ingreso", {
      google: isSocialProviderEnabled("google"),
      apple: isSocialProviderEnabled("apple"),
    });
  });

  const handle = (mode: "login" | "link") => async (req: Request, res: Response) => {
    const provider = String(req.params.provider ?? "").toLowerCase();
    if (!isSocialProvider(provider)) {
      return ErrorResponse(
        res,
        new SocialAuthError(ERROR_CODES.SSO_DISABLED, "Proveedor no soportado.", 404),
      );
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fullName =
      body.fullName && typeof body.fullName === "object"
        ? (body.fullName as Record<string, unknown>)
        : {};
    // La sesión del foro (Authorization) solo se lee en el flujo explícito de
    // vincular. En el login se ignora: un cliente que mande su sesión en todo
    // pedido no puede atar sin querer una cuenta de Google/Apple ajena.
    let forumSession: string | null = null;
    if (mode === "link") {
      const authHeader = req.header("authorization") ?? "";
      forumSession = /^Bearer\s+\S+$/i.test(authHeader)
        ? authHeader.replace(/^Bearer\s+/i, "").trim()
        : null;
    }
    try {
      const result = await socialLogin.execute({
        provider,
        idToken:
          typeof body.idToken === "string"
            ? body.idToken
            : typeof body.identityToken === "string"
              ? body.identityToken
              : "",
        nonce: typeof body.nonce === "string" ? body.nonce : null,
        givenName: typeof fullName.givenName === "string" ? fullName.givenName : null,
        familyName: typeof fullName.familyName === "string" ? fullName.familyName : null,
        mode,
        forumSession,
      });
      return SuccessResponse(
        res,
        200,
        mode === "link" ? "Cuenta vinculada" : "Inicio de sesión exitoso",
        result,
      );
    } catch (error: any) {
      if (error instanceof SocialAuthError) {
        // Igual que ErrorResponse, pero con `result` (prellenado del alta del foro).
        return res.status(error.status).json({
          status: error.status,
          success: false,
          msg: error.message,
          code: error.code,
          result: error.result ?? null,
          pagination: null,
        });
      }
      return ErrorResponse(res, error instanceof Error ? error : new Error(String(error)));
    }
  };

  router.post("/auth/sso/:provider", [limiter], handle("login"));
  router.post("/auth/sso/:provider/link", [limiter], handle("link"));

  return router;
};

export default getSocialAuthRoutes;
