import { Request, Response, Router } from "express";
import { DependencyManager } from "../dependencyManager.js";
import { getFileUrl } from "../helpers/file-url.js";
import type { IRaffleRepository } from "../modules/raffles/infrastructure/repository/RaffleRepository.js";
import {
  normalizeReferralChannel,
  normalizeReferralCode,
} from "../modules/referrals/core/referralPolicy.js";
import type { IReferralRepository } from "../modules/referrals/infrastructure/repository/ReferralRepository.js";
import { clientIp } from "../middlewares/clientIp.js";
import { createSimpleWindowRateLimiter } from "../middlewares/simpleApiRateLimiter.js";
import {
  inviteOgImagePath,
  renderInvitePage,
  renderRaffleSharePage,
  renderUnavailableRafflePage,
  type StoreLinks,
} from "./publicSharePages.js";

const DEFAULT_PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=org.underc0de`;
const DEFAULT_APP_STORE_URL = `https://apps.apple.com/app/id1591350156`;

export const getStoreLinks = (): StoreLinks => ({
  playStoreUrl: process.env.PLAY_STORE_URL?.trim() || DEFAULT_PLAY_STORE_URL,
  // El id de la app en App Store es público (apps.apple.com/app/id1591350156).
  appStoreUrl: process.env.APP_STORE_URL?.trim() || DEFAULT_APP_STORE_URL,
});

/** Origen público de los links (https://api.underc0de.net). */
export const getPublicOrigin = (req: Request): string => {
  const configured = process.env.PUBLIC_WEB_BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  const proto =
    String(req.header("x-forwarded-proto") ?? "").split(",")[0]?.trim() || req.protocol;
  return `${proto}://${req.get("host")}`;
};

const sendHtml = (res: Response, status: number, html: string) => {
  res
    .status(status)
    .set("Cache-Control", "public, max-age=300")
    .type("html")
    .send(html);
};

const PUBLIC_RAFFLE_STATUSES = new Set(["published", "closed", "drawn", "completed", "expired"]);

/**
 * Links públicos para compartir:
 * - GET /raffle/:id  → vista previa (OG) del sorteo + abre underc0de://raffle/<id>
 * - GET /invite/:code → invitación con código + abre underc0de://invite/<code>
 */
export const PublicShareRoutes = (dependencyManager: DependencyManager): Router => {
  const router = Router();
  const raffleRepository = dependencyManager.resolve(
    "raffleRepository",
  ) as IRaffleRepository;
  const referralRepository = dependencyManager.resolve(
    "referralRepository",
  ) as IReferralRepository;
  // La página de invitación consulta la base: se limita por IP como /u/<username>.
  const inviteLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 60,
    key: req => `${clientIp(req)}|invite-page`,
  });

  router.get("/raffle/:id", async (req: Request, res: Response) => {
    const id = String(req.params.id ?? "").trim();
    const origin = getPublicOrigin(req);
    const canonicalUrl = `${origin}/raffle/${encodeURIComponent(id)}`;
    const stores = getStoreLinks();
    try {
      const raffle = await raffleRepository.findById(id);
      if (!raffle || raffle.visibleInApp === false || !PUBLIC_RAFFLE_STATUSES.has(raffle.status)) {
        sendHtml(res, 404, renderUnavailableRafflePage({ canonicalUrl, stores }));
        return;
      }
      sendHtml(
        res,
        200,
        renderRaffleSharePage({
          raffleId: raffle.id,
          title: raffle.title,
          description: raffle.description,
          imageUrl: getFileUrl(raffle.imageUrl),
          canonicalUrl,
          stores,
        }),
      );
    } catch (error) {
      console.error("[share] /raffle falló:", error);
      sendHtml(res, 500, renderUnavailableRafflePage({ canonicalUrl, stores }));
    }
  });

  router.get("/invite/:code", inviteLimiter, async (req: Request, res: Response) => {
    const code = normalizeReferralCode(String(req.params.code ?? ""));
    if (!code) {
      res.status(404).send("Código no válido");
      return;
    }
    // ?c=<canal> viene de las tarjetas para compartir; fuera de la lista se ignora.
    const channel = normalizeReferralChannel(
      typeof req.query.c === "string" ? req.query.c : null,
    );
    const origin = getPublicOrigin(req);
    let inviter: { username: string } | null = null;
    try {
      inviter = await referralRepository.findPublicInviterByCode(code);
    } catch (error) {
      console.error("[share] /invite falló:", (error as Error)?.message ?? error);
    }
    sendHtml(
      res,
      200,
      renderInvitePage({
        // Código inexistente: invitación genérica, sin mostrar ni atribuir el código.
        code: inviter ? code : null,
        channel,
        inviter,
        canonicalUrl: `${origin}/invite/${code}${channel ? `?c=${channel}` : ""}`,
        imageUrl: `${origin}${inviteOgImagePath(channel)}`,
        profileUrl: inviter ? `${origin}/u/${encodeURIComponent(inviter.username)}` : null,
        stores: getStoreLinks(),
      }),
    );
  });

  return router;
};
