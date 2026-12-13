import { Request, Response, Router } from "express";
import {
  androidFingerprintsFromEnv,
  androidPackageFromEnv,
  buildAppleAppSiteAssociation,
  buildAssetLinks,
  iosAppIdsFromEnv,
} from "./wellKnown.js";

/**
 * Configuración (opcional):
 *  - ANDROID_APP_LINK_PACKAGE: paquete de Android (org.underc0de).
 *  - ANDROID_APP_LINK_SHA256: huellas SHA-256 separadas por coma (por defecto,
 *    la firma de Play y la clave de subida).
 *  - IOS_APP_LINK_APP_IDS: <TeamID>.<bundle> separados por coma.
 *
 * Se sirven sin redirección y como application/json (Apple y Google lo exigen).
 * express.static ignora los dotfiles, por eso van como rutas.
 */
export const WellKnownRoutes = (): Router => {
  const router = Router();

  const sendJson = (res: Response, body: unknown) => {
    res
      .status(200)
      .set("Cache-Control", "public, max-age=3600")
      .type("application/json")
      .send(JSON.stringify(body));
  };

  router.get("/.well-known/assetlinks.json", (_req: Request, res: Response) => {
    sendJson(
      res,
      buildAssetLinks(
        androidPackageFromEnv(process.env.ANDROID_APP_LINK_PACKAGE),
        androidFingerprintsFromEnv(process.env.ANDROID_APP_LINK_SHA256),
      ),
    );
  });

  const sendAasa = (_req: Request, res: Response) => {
    sendJson(res, buildAppleAppSiteAssociation(iosAppIdsFromEnv(process.env.IOS_APP_LINK_APP_IDS)));
  };
  router.get("/.well-known/apple-app-site-association", sendAasa);
  // Ubicación vieja que algunos iOS todavía consultan.
  router.get("/apple-app-site-association", sendAasa);

  return router;
};
