/**
 * Archivos de verificación para que los links https de api.underc0de.net
 * abran la app directamente (Android App Links / iOS Universal Links):
 * - /.well-known/assetlinks.json (Android)
 * - /.well-known/apple-app-site-association (iOS)
 *
 * Las huellas y los App IDs son públicos (van en cualquier APK / en el AASA de
 * cualquier sitio). Se pueden cambiar por env sin tocar el código.
 */

export const DEFAULT_ANDROID_PACKAGE = "org.underc0de";

/**
 * SHA-256 de los certificados que firman la app en Android:
 * - firma de la app de Play (Play App Signing): lo que instala la tienda;
 * - clave de subida: los APK que firmamos nosotros (pruebas locales).
 */
export const DEFAULT_ANDROID_SHA256_FINGERPRINTS = [
  "80:29:8E:64:5D:65:1C:F0:D1:74:3D:10:6B:E1:93:A4:64:E9:0C:39:5D:0B:DF:FF:6D:AD:57:EE:AB:48:DD:E0",
  "84:10:D3:58:EE:F8:E4:F0:4A:5D:C2:D5:10:F9:1E:B5:BA:C1:E3:67:65:FA:0D:9E:9A:29:F9:D2:A5:77:0A:B4",
];

/** <Team ID>.<bundle id> de la app de iOS. */
export const DEFAULT_IOS_APP_IDS = ["L7LZDTDRPZ.com.underc0de.org"];

/** Rutas que abre la app; el resto (API, /raffle, etc.) sigue en el navegador. */
export const APP_LINK_PATH_PREFIXES = ["/connect/", "/u/", "/invite/"];

const FINGERPRINT_PATTERN = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const PACKAGE_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const IOS_APP_ID_PATTERN = /^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/;

const splitList = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** Huellas válidas de la env (lista separada por comas) o las de siempre. */
export const androidFingerprintsFromEnv = (raw: string | undefined): string[] => {
  const fromEnv = splitList(raw)
    .map((fp) => fp.toUpperCase())
    .filter((fp) => FINGERPRINT_PATTERN.test(fp));
  return fromEnv.length ? Array.from(new Set(fromEnv)) : DEFAULT_ANDROID_SHA256_FINGERPRINTS;
};

export const androidPackageFromEnv = (raw: string | undefined): string => {
  const value = (raw ?? "").trim();
  return PACKAGE_PATTERN.test(value) ? value : DEFAULT_ANDROID_PACKAGE;
};

export const iosAppIdsFromEnv = (raw: string | undefined): string[] => {
  const fromEnv = splitList(raw).filter((id) => IOS_APP_ID_PATTERN.test(id));
  return fromEnv.length ? Array.from(new Set(fromEnv)) : DEFAULT_IOS_APP_IDS;
};

export const buildAssetLinks = (packageName: string, fingerprints: string[]) => [
  {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: packageName,
      sha256_cert_fingerprints: fingerprints,
    },
  },
];

/**
 * Formato nuevo (components, iOS 13+) y viejo (paths) juntos: cada versión de
 * iOS lee el que entiende.
 */
export const buildAppleAppSiteAssociation = (appIds: string[]) => ({
  applinks: {
    apps: [],
    details: appIds.map((appID) => ({
      appID,
      appIDs: [appID],
      paths: APP_LINK_PATH_PREFIXES.map((prefix) => `${prefix}*`),
      components: APP_LINK_PATH_PREFIXES.map((prefix) => ({ "/": `${prefix}*` })),
    })),
  },
});
