import { Request, Response, Router } from "express";
import { DependencyManager } from "../dependencyManager.js";
import { getFileUrl } from "../helpers/file-url.js";
import type { IRaffleRepository } from "../modules/raffles/infrastructure/repository/RaffleRepository.js";
import { normalizeReferralCode } from "../modules/referrals/core/referralPolicy.js";
import {
  renderInvitePage,
  renderRaffleSharePage,
  renderUnavailableRafflePage,
  type StoreLinks,
} from "./publicSharePages.js";

const DEFAULT_PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=org.underc0de`;

const getStoreLinks = (): StoreLinks => ({
  playStoreUrl: process.env.PLAY_STORE_URL?.trim() || DEFAULT_PLAY_STORE_URL,
  // Sin default: el id de App Store se configura por entorno (ver docs/SORTEOS-Y-REFERIDOS.md).
  appStoreUrl: process.env.APP_STORE_URL?.trim() || null,
});

/** Origen público de los links (https://api.underc0de.net). */
const getPublicOrigin = (req: Request): string => {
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

  router.get("/invite/:code", (req: Request, res: Response) => {
    const code = normalizeReferralCode(String(req.params.code ?? ""));
    if (!code) {
      res.status(404).send("Código no válido");
      return;
    }
    const origin = getPublicOrigin(req);
    sendHtml(
      res,
      200,
      renderInvitePage({
        code,
        canonicalUrl: `${origin}/invite/${code}`,
        stores: getStoreLinks(),
      }),
    );
  });

  return router;
};
