/**
 * Configuración del motor de mails, toda por entorno. Por defecto NO envía nada:
 * hace falta MAIL_SENDING_ENABLED=true, un proveedor completo y el secreto de bajas.
 *
 *  MAIL_SENDING_ENABLED     "true" para permitir envíos (campañas y pruebas). Default: apagado.
 *  MAIL_PROVIDER            "ses" (Amazon SES v2) o "brevo".
 *  MAIL_FROM_EMAIL          remitente (dominio con SPF/DKIM del proveedor), p. ej. novedades@underc0de.org
 *  MAIL_FROM_NAME           nombre visible. Default: Underc0de
 *  MAIL_REPLY_TO            opcional
 *  MAIL_RATE_PER_MINUTE     mails por minuto. Default 20 (máx. 300)
 *  MAIL_DAILY_LIMIT         tope en 24 h móviles. Default 500 (máx. 50000)
 *  MAIL_MIN_DAYS_BETWEEN    días mínimos entre dos mails a la misma persona. Default 7
 *  MAIL_UNSUBSCRIBE_SECRET  secreto HMAC de los enlaces de baja (32+ caracteres)
 *  MAIL_PUBLIC_BASE_URL     origen público de la API (default PUBLIC_WEB_BASE_URL)
 *  MAIL_FOOTER_ADDRESS      opcional: dirección o razón social al pie
 *  MAIL_SES_REGION / MAIL_SES_ACCESS_KEY_ID / MAIL_SES_SECRET_ACCESS_KEY / MAIL_SES_CONFIGURATION_SET
 *  MAIL_BREVO_API_KEY
 */

export type MailProviderName = "ses" | "brevo";

export type MailConfig = {
  enabled: boolean;
  provider: MailProviderName | null;
  fromEmail: string | null;
  fromName: string;
  replyTo: string | null;
  ratePerMinute: number;
  dailyLimit: number;
  minDaysBetween: number;
  unsubscribeSecret: string | null;
  publicBaseUrl: string | null;
  footerAddress: string | null;
  appStoreUrl: string | null;
  playStoreUrl: string | null;
  ses: { region: string; accessKeyId: string; secretAccessKey: string; configurationSet: string | null } | null;
  brevo: { apiKey: string } | null;
};

type Env = Record<string, string | undefined>;

const str = (env: Env, key: string): string | null => {
  const value = env[key]?.trim();
  return value ? value : null;
};

const int = (env: Env, key: string, fallback: number, min: number, max: number): number => {
  const raw = env[key]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  return Math.min(max, Math.max(min, Number(raw)));
};

const SIMPLE_EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

export const readMailConfig = (env: Env = process.env): MailConfig => {
  const providerRaw = str(env, "MAIL_PROVIDER")?.toLowerCase();
  const provider: MailProviderName | null = providerRaw === "ses" || providerRaw === "brevo" ? providerRaw : null;
  const fromEmail = str(env, "MAIL_FROM_EMAIL");
  const replyTo = str(env, "MAIL_REPLY_TO");
  const baseUrl = str(env, "MAIL_PUBLIC_BASE_URL") ?? str(env, "PUBLIC_WEB_BASE_URL");
  const region = str(env, "MAIL_SES_REGION");
  const accessKeyId = str(env, "MAIL_SES_ACCESS_KEY_ID");
  const secretAccessKey = str(env, "MAIL_SES_SECRET_ACCESS_KEY");
  const brevoKey = str(env, "MAIL_BREVO_API_KEY");
  const secret = str(env, "MAIL_UNSUBSCRIBE_SECRET");

  return {
    enabled: env.MAIL_SENDING_ENABLED?.trim() === "true",
    provider,
    fromEmail: fromEmail && SIMPLE_EMAIL.test(fromEmail) ? fromEmail : null,
    fromName: (str(env, "MAIL_FROM_NAME") ?? "Underc0de").replace(/[\r\n"<>]/g, "").slice(0, 60),
    replyTo: replyTo && SIMPLE_EMAIL.test(replyTo) ? replyTo : null,
    ratePerMinute: int(env, "MAIL_RATE_PER_MINUTE", 20, 1, 300),
    dailyLimit: int(env, "MAIL_DAILY_LIMIT", 500, 1, 50000),
    minDaysBetween: int(env, "MAIL_MIN_DAYS_BETWEEN", 7, 0, 365),
    unsubscribeSecret: secret && secret.length >= 32 ? secret : null,
    publicBaseUrl: baseUrl && /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(baseUrl.replace(/\/+$/, "")) ? baseUrl.replace(/\/+$/, "") : null,
    footerAddress: str(env, "MAIL_FOOTER_ADDRESS")?.slice(0, 200) ?? null,
    appStoreUrl: str(env, "PUBLIC_APP_STORE_URL"),
    playStoreUrl: str(env, "PUBLIC_PLAY_STORE_URL"),
    ses:
      region && /^[a-z]{2}-[a-z]+-\d$/.test(region) && accessKeyId && secretAccessKey
        ? { region, accessKeyId, secretAccessKey, configurationSet: str(env, "MAIL_SES_CONFIGURATION_SET") }
        : null,
    brevo: brevoKey ? { apiKey: brevoKey } : null,
  };
};

/** Qué falta para poder enviar (vacío = listo). Sin secretos: apto para mostrar en el panel. */
export const missingForSending = (config: MailConfig): string[] => {
  const missing: string[] = [];
  if (!config.enabled) missing.push("MAIL_SENDING_ENABLED=true (interruptor general, hoy apagado)");
  if (!config.provider) missing.push("MAIL_PROVIDER (ses o brevo)");
  if (config.provider === "ses" && !config.ses) missing.push("Credenciales de Amazon SES (MAIL_SES_*)");
  if (config.provider === "brevo" && !config.brevo) missing.push("MAIL_BREVO_API_KEY");
  if (!config.fromEmail) missing.push("MAIL_FROM_EMAIL");
  if (!config.unsubscribeSecret) missing.push("MAIL_UNSUBSCRIBE_SECRET (32+ caracteres)");
  if (!config.publicBaseUrl) missing.push("MAIL_PUBLIC_BASE_URL o PUBLIC_WEB_BASE_URL (https)");
  return missing;
};

/** Vista pública de la configuración para el panel (sin claves). */
export const publicConfigView = (config: MailConfig) => ({
  enabled: config.enabled,
  provider: config.provider,
  fromEmail: config.fromEmail,
  fromName: config.fromName,
  ratePerMinute: config.ratePerMinute,
  dailyLimit: config.dailyLimit,
  minDaysBetween: config.minDaysBetween,
  missing: missingForSending(config),
  ready: missingForSending(config).length === 0,
});
