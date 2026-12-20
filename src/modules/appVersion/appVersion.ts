/**
 * Última versión publicada de la app en cada tienda (aviso "Hay una actualización" en la
 * app). Lógica pura + caché en memoria; la ruta está en routes/AppVersionRoute.ts.
 *
 * - iOS: se consulta la iTunes Lookup API (URL fija, sin datos del pedido) con timeout
 *   corto y caché de 1 h. Si falla, se usa el último valor bueno o APP_LATEST_VERSION_IOS.
 * - Android: Google Play no tiene API pública; se toma de APP_LATEST_VERSION_ANDROID.
 * - APP_MIN_VERSION_ANDROID / APP_MIN_VERSION_IOS (opcionales): por debajo de esa versión
 *   la app no deja posponer la actualización.
 *
 * Todo valor que sale de acá pasó por parseSemver (x.y.z estricto), venga de Apple o del .env.
 */

export type AppPlatform = "ios" | "android";

export const APP_PLATFORMS: readonly AppPlatform[] = ["ios", "android"];

export const IOS_BUNDLE_ID = "com.underc0de.org";
export const IOS_APP_ID = "1591350156";
export const ANDROID_PACKAGE = "org.underc0de";

export const STORE_URLS: Record<AppPlatform, string> = {
  ios: `https://apps.apple.com/app/id${IOS_APP_ID}`,
  android: `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`,
};

export const ITUNES_LOOKUP_URL = `https://itunes.apple.com/lookup?bundleId=${IOS_BUNDLE_ID}&country=ar`;

export interface LatestVersionInfo {
  platform: AppPlatform;
  latestVersion: string | null;
  minVersion: string | null;
  storeUrl: string;
}

export const parsePlatform = (value: unknown): AppPlatform | null => {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return (APP_PLATFORMS as readonly string[]).includes(v) ? (v as AppPlatform) : null;
};

const SEMVER_RE = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;

/** x.y.z estricto (sin prefijos, sufijos ni ceros a la izquierda; cada parte < 10000). */
export const parseSemver = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return SEMVER_RE.test(v) ? v : null;
};

/** -1 si a < b, 0 si son iguales, 1 si a > b. Ambos deben ser semver válidos. */
export const compareSemver = (a: string, b: string): number => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
};

/** Mínima: solo si es válida y no supera la última (si no, la app quedaría bloqueada). */
const sanitizeMin = (min: string | null, latest: string | null): string | null => {
  if (!min || !latest) return null;
  return compareSemver(min, latest) <= 0 ? min : null;
};

/** Saca la versión de la respuesta de iTunes Lookup (exige el bundle y el id esperados). */
export const versionFromItunesLookup = (body: unknown): string | null => {
  if (!body || typeof body !== "object") return null;
  const results = (body as { results?: unknown }).results;
  if (!Array.isArray(results)) return null;
  for (const r of results) {
    if (!r || typeof r !== "object") continue;
    const item = r as { bundleId?: unknown; trackId?: unknown; version?: unknown };
    if (item.bundleId !== IOS_BUNDLE_ID || String(item.trackId) !== IOS_APP_ID) continue;
    return parseSemver(item.version);
  }
  return null;
};

export type ItunesFetcher = () => Promise<unknown>;

/**
 * Caché de la versión de iOS: un pedido a Apple por hora como mucho (más un reintento cada
 * `retryMs` si falló), una sola consulta en vuelo, y el último valor bueno si Apple falla.
 */
export const createIosVersionCache = (
  fetcher: ItunesFetcher,
  opts: { ttlMs?: number; retryMs?: number; now?: () => number } = {},
) => {
  const ttlMs = opts.ttlMs ?? 60 * 60_000;
  const retryMs = opts.retryMs ?? 5 * 60_000;
  const clock = opts.now ?? Date.now;
  let lastGood: string | null = null;
  let nextFetchAt = 0;
  let inFlight: Promise<string | null> | null = null;

  return async (): Promise<string | null> => {
    if (clock() < nextFetchAt) return lastGood;
    if (!inFlight) {
      inFlight = (async () => {
        try {
          const v = versionFromItunesLookup(await fetcher());
          if (v) {
            lastGood = v;
            nextFetchAt = clock() + ttlMs;
          } else {
            nextFetchAt = clock() + retryMs;
          }
        } catch (error) {
          console.warn("[app-version] iTunes lookup falló:", error instanceof Error ? error.message : error);
          nextFetchAt = clock() + retryMs;
        }
        return lastGood;
      })().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  };
};

type Env = Record<string, string | undefined>;

export const buildLatestVersionInfo = (
  platform: AppPlatform,
  env: Env,
  iosFromStore: string | null,
): LatestVersionInfo => {
  const latest =
    platform === "ios"
      ? iosFromStore ?? parseSemver(env.APP_LATEST_VERSION_IOS)
      : parseSemver(env.APP_LATEST_VERSION_ANDROID);
  const minRaw = parseSemver(platform === "ios" ? env.APP_MIN_VERSION_IOS : env.APP_MIN_VERSION_ANDROID);
  return {
    platform,
    latestVersion: latest,
    minVersion: sanitizeMin(minRaw, latest),
    storeUrl: STORE_URLS[platform],
  };
};
