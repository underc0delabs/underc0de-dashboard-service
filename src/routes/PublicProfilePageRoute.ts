import { Request, Response, Router } from "express";
import { DependencyManager } from "../dependencyManager.js";
import { getFileUrl } from "../helpers/file-url.js";
import {
  PUBLIC_USERNAME_PATTERN,
  renderPublicProfileNotFoundPage,
  renderPublicProfilePage,
} from "../helpers/publicProfilePage.js";
import { createSimpleWindowRateLimiter } from "../middlewares/simpleApiRateLimiter.js";
import { IUserRepository } from "../modules/users/core/repository/IMongoUserRepository.js";
import { toPublicProfessionalProfile } from "../modules/users/core/domain/professionalProfile.js";
import { clientIp } from "../middlewares/clientIp.js";

const fullName = (name?: string | null, lastname?: string | null): string => {
  const n = (name ?? "").trim();
  const l = (lastname ?? "").trim();
  if (!l || n === l || n.endsWith(l)) return n || l;
  return `${n} ${l}`.trim();
};

/**
 * Configuración (opcional, ver README):
 *  - PUBLIC_WEB_BASE_URL: origen público para og:url (por defecto, el host del pedido).
 *  - PUBLIC_APP_STORE_URL / PUBLIC_PLAY_STORE_URL: botones de descarga.
 */
const storeOptions = () => ({
  appStoreUrl: process.env.PUBLIC_APP_STORE_URL?.trim() || null,
  playStoreUrl: process.env.PUBLIC_PLAY_STORE_URL?.trim() || null,
});

const publicBaseUrl = (req: Request): string => {
  const fromEnv = process.env.PUBLIC_WEB_BASE_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  const proto = (req.header("x-forwarded-proto") ?? req.protocol ?? "https").split(",")[0].trim();
  return `${proto}://${req.get("host")}`;
};

/** GET /u/<username>: página pública y compartible del perfil profesional. */
export const PublicProfilePageRoute = (dependencyManager: DependencyManager): Router => {
  const router = Router();
  const userRepository = dependencyManager.resolve("userRepository") as IUserRepository;
  const limiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 60,
    key: (req) => `${clientIp(req)}|public-profile-page`,
  });

  router.get("/u/:username", limiter, async (req: Request, res: Response) => {
    let username = "";
    try {
      username = decodeURIComponent(String(req.params.username ?? "")).trim();
    } catch {
      username = "";
    }

    const notFound = () =>
      res.status(404).type("html").send(renderPublicProfileNotFoundPage(storeOptions()));

    if (!PUBLIC_USERNAME_PATTERN.test(username)) {
      notFound();
      return;
    }

    try {
      const user: any = await userRepository.getOneByUsernameIgnoreCase(username);
      if (!user || user.status === false) {
        notFound();
        return;
      }
      const pageUrl = `${publicBaseUrl(req)}/u/${encodeURIComponent(user.username)}`;
      const html = renderPublicProfilePage(
        {
          username: String(user.username),
          displayName: fullName(user.name, user.lastname),
          avatarUrl: getFileUrl(user.avatar ?? null),
          isPro: Boolean(user.is_pro),
          memberSince: user.createdAt ?? null,
          professional: toPublicProfessionalProfile(user),
        },
        {
          pageUrl,
          deepLink: `underc0de://u/${encodeURIComponent(user.username)}`,
          ...storeOptions(),
        },
      );
      res.set("Cache-Control", "public, max-age=300");
      res.status(200).type("html").send(html);
    } catch (error) {
      console.error("[PublicProfilePage]", (error as Error)?.message ?? error);
      res.status(500).type("html").send("<!DOCTYPE html><p>No se pudo cargar el perfil.</p>");
    }
  });

  return router;
};
