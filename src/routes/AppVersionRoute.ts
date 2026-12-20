import axios from "axios";
import { Request, Response, Router } from "express";
import {
  ITUNES_LOOKUP_URL,
  ItunesFetcher,
  buildLatestVersionInfo,
  createIosVersionCache,
  parsePlatform,
} from "../modules/appVersion/appVersion.js";
import { createSimpleWindowRateLimiter } from "../middlewares/simpleApiRateLimiter.js";
import { clientIp } from "../middlewares/clientIp.js";

/** URL fija (no depende del pedido): sin redirecciones y con tope de tamaño y tiempo. */
const fetchItunesLookup: ItunesFetcher = async () => {
  const { data } = await axios.get(ITUNES_LOOKUP_URL, {
    timeout: 4000,
    maxRedirects: 0,
    maxContentLength: 512 * 1024,
    responseType: "json",
    headers: { Accept: "application/json" },
  });
  return data;
};

/**
 * GET /api/v1/app/latest-version?platform=ios|android — público y de solo lectura (la app
 * lo consulta al abrir, con o sin sesión). Sin datos de usuario. `platform` va por
 * allow-list; las versiones salen validadas como x.y.z. Variables: ver modules/appVersion.
 */
export const AppVersionRoute = (opts: { fetchItunes?: ItunesFetcher; env?: Record<string, string | undefined> } = {}) => {
  const router = Router();
  const getIosVersion = createIosVersionCache(opts.fetchItunes ?? fetchItunesLookup);
  const env = opts.env ?? process.env;
  const limiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 30,
    key: (req) => `${clientIp(req)}|app-latest-version`,
    code: "UC-VER-429",
  });

  router.get("/app/latest-version", limiter, async (req: Request, res: Response) => {
    const platform = parsePlatform(req.query.platform);
    if (!platform) {
      return res.status(400).json({ status: 400, success: false, msg: "Plataforma inválida", code: "UC-VER-400" });
    }
    try {
      const iosVersion = platform === "ios" ? await getIosVersion() : null;
      const result = buildLatestVersionInfo(platform, env, iosVersion);
      res.set("Cache-Control", "public, max-age=600");
      return res.status(200).json({ status: 200, success: true, msg: "Última versión", result });
    } catch (error) {
      console.warn("[app-version] no disponible:", error instanceof Error ? error.message : error);
      return res.status(503).json({ status: 503, success: false, msg: "No disponible", code: "UC-VER-503" });
    }
  });

  return router;
};
