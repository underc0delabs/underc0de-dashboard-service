import { Request, Response, Router } from "express";
import configs from "../../../../configs.js";
import { DependencyManager } from "../../../../dependencyManager.js";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import {
  findForumMemberByEmail,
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

  const socialLogin = SocialLoginAction({
    verifiers: {
      google: GoogleTokenVerifier(configs.sso.google_client_ids),
      apple: AppleTokenVerifier(configs.sso.apple_audiences),
    },
    isEnabled: isSocialProviderEnabled,
    forumMembers: {
      findByEmail: findForumMemberByEmail,
      isBanned: isForumMemberBanned,
    },
    issueForumToken: createForumTokenIssuer(
      String(configs.forum_jwt_secret ?? ""),
      configs.sso.forum_token_ttl_days,
    ),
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

  router.post("/auth/sso/:provider", [limiter], async (req: Request, res: Response) => {
    const provider = String(req.params.provider ?? "").toLowerCase();
    if (!isSocialProvider(provider)) {
      return ErrorResponse(
        res,
        new SocialAuthError(ERROR_CODES.SSO_DISABLED, "Proveedor no soportado.", 404),
      );
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fullName = (body.fullName ?? {}) as Record<string, unknown>;
    try {
      const result = await socialLogin.execute({
        provider,
        idToken: String(body.idToken ?? body.identityToken ?? ""),
        nonce: typeof body.nonce === "string" ? body.nonce : null,
        givenName: typeof fullName.givenName === "string" ? fullName.givenName : null,
        familyName: typeof fullName.familyName === "string" ? fullName.familyName : null,
      });
      return SuccessResponse(res, 200, "Inicio de sesión exitoso", result);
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
  });

  return router;
};

export default getSocialAuthRoutes;
