import { Request, Response, Router } from "express";
import { DependencyManager } from "../dependencyManager.js";
import { clientIp } from "../middlewares/clientIp.js";
import { createSimpleWindowRateLimiter } from "../middlewares/simpleApiRateLimiter.js";
import { toPublicProfile } from "../modules/connections/core/helpers/publicProfile.js";
import type { IConnectionRepository } from "../modules/connections/infrastructure/repository/ConnectionRepository.js";
import {
  CONNECT_SHARE_CODE_PATTERN,
  renderConnectPage,
  type ConnectPageMember,
} from "./connectLandingPage.js";
import { getPublicOrigin, getStoreLinks } from "./PublicShareRoutes.js";

/**
 * GET /connect/<código>: destino del QR de la credencial. Con la app instalada
 * lo abren los App Links / Universal Links; si no, esta página invita a
 * abrirla o instalarla.
 *
 * Muestra nombre, usuario y avatar del dueño del código: es lo mismo que ya
 * devuelve sin sesión GET /api/v1/connections/resolve?shareCode=.
 */
export const ConnectRedirectRoute = (dependencyManager: DependencyManager): Router => {
  const router = Router();
  const connectionRepository = dependencyManager.resolve(
    "connectionRepository",
  ) as IConnectionRepository;
  // Consulta la base: mismo límite por IP que /u/<username> y /invite/<code>.
  const limiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 60,
    key: (req) => `${clientIp(req)}|connect-page`,
  });

  router.get("/connect/:shareCode", limiter, async (req: Request, res: Response) => {
    let shareCode = "";
    try {
      shareCode = decodeURIComponent(String(req.params.shareCode ?? "")).trim();
    } catch {
      shareCode = "";
    }

    if (!CONNECT_SHARE_CODE_PATTERN.test(shareCode)) {
      res.status(404).send("Código no válido");
      return;
    }

    let member: ConnectPageMember | null = null;
    try {
      const user = await connectionRepository.findUserByShareCode(shareCode);
      if (user) {
        const profile = toPublicProfile(user);
        member = profile.username
          ? {
              username: profile.username,
              displayName: profile.displayName,
              avatarUrl: profile.avatarUrl,
            }
          : null;
      }
    } catch (error) {
      // Sin base igual se muestra la página genérica: el link sigue sirviendo.
      console.error("[connect] no se pudo resolver el código:", (error as Error)?.message ?? error);
    }

    res
      .status(200)
      // El código se puede rotar: que no quede cacheado mucho tiempo.
      .set("Cache-Control", "private, max-age=60")
      .type("html")
      .send(
        renderConnectPage({
          shareCode,
          member,
          canonicalUrl: `${getPublicOrigin(req)}/connect/${encodeURIComponent(shareCode)}`,
          stores: getStoreLinks(),
        }),
      );
  });

  return router;
};
