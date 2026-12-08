/**
 * Configuración de la credencial en Wallet. Todo sale de variables de entorno:
 * certificados y claves viven fuera del repo (rutas absolutas en el servidor).
 *
 * Apple Wallet (PassKit):
 *   APPLE_WALLET_PASS_TYPE_ID      Pass Type ID, ej. pass.net.underc0de.member
 *   APPLE_WALLET_TEAM_ID           Team ID de Apple Developer (L7LZDTDRPZ)
 *   APPLE_WALLET_CERT_PATH         Certificado del Pass Type ID en PEM
 *   APPLE_WALLET_KEY_PATH          Clave privada del certificado en PEM
 *   APPLE_WALLET_KEY_PASSPHRASE    (opcional) passphrase de la clave
 *   APPLE_WALLET_WWDR_PATH         Certificado intermedio Apple WWDR (G4) en PEM
 *   APPLE_WALLET_ORGANIZATION_NAME (opcional, default "Underc0de")
 *   APPLE_WALLET_UPDATES_ENABLED   (opcional) "true" para activar el web service
 *                                  de actualizaciones y los push de APNs
 *
 * Google Wallet:
 *   GOOGLE_WALLET_ISSUER_ID              Issuer ID de Google Pay & Wallet Console
 *   GOOGLE_WALLET_SERVICE_ACCOUNT_PATH   JSON de la service account (con private_key)
 *   GOOGLE_WALLET_CLASS_SUFFIX           (opcional, default "underc0de_member")
 *   GOOGLE_WALLET_LOGO_URL               (opcional) logo HTTPS público; default
 *                                        <PUBLIC_BASE_URL>/wallet/logo.png
 *   GOOGLE_WALLET_ORIGINS                (opcional) orígenes web separados por coma
 *
 * Ambos:
 *   PUBLIC_BASE_URL   Origen público de esta API sin /api/v1
 *                     (ej. https://api.underc0de.net). Se usa para el QR
 *                     (/connect/<shareCode>, igual que la app), el web service
 *                     de PassKit y los links de descarga.
 */

type Env = Record<string, string | undefined>;

const read = (env: Env, key: string): string | null => {
  const value = env[key]?.trim();
  return value ? value : null;
};

const isTruthy = (value: string | null): boolean =>
  value === "true" || value === "1";

export const normalizePublicBaseUrl = (value: string | null): string | null => {
  if (!value) return null;
  const trimmed = value.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  return /^https?:\/\/[^\s/]+/.test(trimmed) ? trimmed : null;
};

export interface AppleWalletConfig {
  passTypeIdentifier: string;
  teamIdentifier: string;
  organizationName: string;
  certPath: string;
  keyPath: string;
  keyPassphrase: string | null;
  wwdrPath: string;
  publicBaseUrl: string;
  updatesEnabled: boolean;
  /** URL que va en pass.json; null si las actualizaciones están apagadas. */
  webServiceURL: string | null;
}

export interface GoogleWalletConfig {
  issuerId: string;
  serviceAccountPath: string;
  classSuffix: string;
  logoUrl: string;
  origins: string[];
  publicBaseUrl: string;
}

export type ConfigResult<T> =
  | { ok: true; config: T }
  | { ok: false; missing: string[] };

/** Ruta (dentro del prefijo /api/v1) donde vive el web service de PassKit. */
export const PASSKIT_WEB_SERVICE_PATH = "/api/v1/wallet/passkit";

export const readAppleWalletConfig = (
  env: Env = process.env
): ConfigResult<AppleWalletConfig> => {
  const required = {
    APPLE_WALLET_PASS_TYPE_ID: read(env, "APPLE_WALLET_PASS_TYPE_ID"),
    APPLE_WALLET_TEAM_ID: read(env, "APPLE_WALLET_TEAM_ID"),
    APPLE_WALLET_CERT_PATH: read(env, "APPLE_WALLET_CERT_PATH"),
    APPLE_WALLET_KEY_PATH: read(env, "APPLE_WALLET_KEY_PATH"),
    APPLE_WALLET_WWDR_PATH: read(env, "APPLE_WALLET_WWDR_PATH"),
    PUBLIC_BASE_URL: normalizePublicBaseUrl(read(env, "PUBLIC_BASE_URL")),
  };
  const missing = Object.entries(required)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) return { ok: false, missing };

  const publicBaseUrl = required.PUBLIC_BASE_URL!;
  // Apple exige HTTPS para el web service (salvo en desarrollo con el flag de Ajustes).
  const updatesEnabled =
    isTruthy(read(env, "APPLE_WALLET_UPDATES_ENABLED")) &&
    publicBaseUrl.startsWith("https://");

  return {
    ok: true,
    config: {
      passTypeIdentifier: required.APPLE_WALLET_PASS_TYPE_ID!,
      teamIdentifier: required.APPLE_WALLET_TEAM_ID!,
      organizationName: read(env, "APPLE_WALLET_ORGANIZATION_NAME") ?? "Underc0de",
      certPath: required.APPLE_WALLET_CERT_PATH!,
      keyPath: required.APPLE_WALLET_KEY_PATH!,
      keyPassphrase: read(env, "APPLE_WALLET_KEY_PASSPHRASE"),
      wwdrPath: required.APPLE_WALLET_WWDR_PATH!,
      publicBaseUrl,
      updatesEnabled,
      webServiceURL: updatesEnabled
        ? `${publicBaseUrl}${PASSKIT_WEB_SERVICE_PATH}`
        : null,
    },
  };
};

export const readGoogleWalletConfig = (
  env: Env = process.env
): ConfigResult<GoogleWalletConfig> => {
  const required = {
    GOOGLE_WALLET_ISSUER_ID: read(env, "GOOGLE_WALLET_ISSUER_ID"),
    GOOGLE_WALLET_SERVICE_ACCOUNT_PATH: read(env, "GOOGLE_WALLET_SERVICE_ACCOUNT_PATH"),
    PUBLIC_BASE_URL: normalizePublicBaseUrl(read(env, "PUBLIC_BASE_URL")),
  };
  const missing = Object.entries(required)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) return { ok: false, missing };

  const publicBaseUrl = required.PUBLIC_BASE_URL!;
  const rawSuffix = read(env, "GOOGLE_WALLET_CLASS_SUFFIX") ?? "underc0de_member";
  return {
    ok: true,
    config: {
      issuerId: required.GOOGLE_WALLET_ISSUER_ID!,
      serviceAccountPath: required.GOOGLE_WALLET_SERVICE_ACCOUNT_PATH!,
      classSuffix: rawSuffix.replace(/[^\w.-]/g, "_"),
      logoUrl: read(env, "GOOGLE_WALLET_LOGO_URL") ?? `${publicBaseUrl}/wallet/logo.png`,
      origins: (read(env, "GOOGLE_WALLET_ORIGINS") ?? "")
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
      publicBaseUrl,
    },
  };
};
