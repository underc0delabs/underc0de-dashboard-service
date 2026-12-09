import { Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { IWalletActions } from "../../core/actions/walletActionsProvider.js";
import { WalletControllers } from "../controllers/WalletControllers.js";
import { clientIp } from "../../../../middlewares/clientIp.js";
import { resolveForumLinkedUser } from "../../../../middlewares/ResolveForumLinkedUser.js";

const getWalletRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const actions = dependencyManager.resolve("walletActions") as IWalletActions;
  const c = WalletControllers(actions);
  // La app no manda X-User-Id acá: se resuelve la cuenta vinculada por el username del foro.
  const auth = [jwtOrAppKeyAuth(jwtValidator), resolveForumLinkedUser];

  const perUser = (name: string, max: number) =>
    createSimpleWindowRateLimiter({
      windowMs: 60_000,
      max,
      key: (req) => `wallet-${name}:${(req as any).auth?.id ?? clientIp(req)}`,
    });
  const perIp = (name: string, max: number) =>
    createSimpleWindowRateLimiter({
      windowMs: 60_000,
      max,
      key: (req) => `wallet-${name}:${clientIp(req)}`,
    });

  const router = Router();

  // App (sesión del usuario)
  router.get("/users/me/wallet", auth, c.status);
  router.get("/users/me/wallet/apple", [...auth, perUser("apple", 10)], c.applePass);
  router.post("/users/me/wallet/apple/link", [...auth, perUser("apple-link", 10)], c.appleLink);
  router.get("/users/me/wallet/google", [...auth, perUser("google", 10)], c.googleSaveUrl);

  // Descarga con token de un solo uso (la abre Safari, sin header de sesión)
  router.get("/wallet/apple/download/:token", perIp("download", 30), c.appleDownload);

  // Web service de PassKit (lo llama Wallet; autentica con "ApplePass <token>")
  const passkit = "/wallet/passkit/v1";
  const passkitLimiter = perIp("passkit", 120);
  router.post(
    `${passkit}/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier/:serialNumber`,
    passkitLimiter,
    c.passkitRegister
  );
  router.delete(
    `${passkit}/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier/:serialNumber`,
    passkitLimiter,
    c.passkitUnregister
  );
  router.get(
    `${passkit}/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier`,
    passkitLimiter,
    c.passkitList
  );
  router.get(`${passkit}/passes/:passTypeIdentifier/:serialNumber`, passkitLimiter, c.passkitGetPass);
  router.post(`${passkit}/log`, passkitLimiter, c.passkitLog);

  return router;
};

export default getWalletRoutes;
