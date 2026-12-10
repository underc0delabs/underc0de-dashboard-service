/**
 * Configuración del motor de mails, toda por entorno. Por defecto NO envía nada:
 * hace falta MAIL_SENDING_ENABLED=true, un proveedor completo y el secreto de bajas.
 *
 *  MAIL_SENDING_ENABLED     "true" para permitir envíos (campañas y pruebas). Default: apagado.
 *  MAIL_PROVIDER            "ses" (Amazon SES v2), "brevo" o "smtp" (relay propio: el postfix del foro por túnel).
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
 *
 * Relay SMTP (MAIL_PROVIDER=smtp; ver smtpClient.ts y documentacion/operaciones.md):
 *  MAIL_SMTP_SOCKET         socket unix del túnel (preferido: solo root lo puede abrir), p. ej. /run/forum-smtp/smtp.sock
 *  MAIL_SMTP_HOST / MAIL_SMTP_PORT   alternativa TCP (default 127.0.0.1:2525)
 *  MAIL_SMTP_STARTTLS       "true" para exigir STARTTLS (default: no; el túnel SSH ya cifra)
 *  MAIL_SMTP_TLS_SERVERNAME nombre a verificar en el certificado (default MAIL_SMTP_HOST)
 *  MAIL_SMTP_USER / MAIL_SMTP_PASSWORD  AUTH PLAIN opcional (solo con STARTTLS o por socket/loopback)
 *  MAIL_SMTP_TIMEOUT_MS     timeout por etapa. Default 15000 (5000..120000)
 *  MAIL_SMTP_HELO           nombre para EHLO. Default api.underc0de.net
 *  MAIL_SMTP_ENVELOPE_FROM  remitente del sobre (adónde vuelven los rebotes). Default MAIL_FROM_EMAIL
 *  MAIL_PAUSE_MICROSOFT     "false" para mandar a hotmail/outlook/live/msn por SMTP. Default: pausado
 *
 * Coordinación con los mails masivos del foro (base del foro, solo lectura, FORUM_DB_*):
 *  MAIL_FORUM_COORDINATION  "false" para desactivarla. Default activa si hay FORUM_DB_*; con MAIL_PROVIDER=smtp es obligatoria.
 *  MAIL_FORUM_EXCLUDED_MEMBERS  ids de miembros del foro que nunca reciben masivos. Default "98126,180758"
 *  MAIL_FORUM_QUIET_MINUTES no mandar si el foro mandó un masivo hace menos de N minutos. Default 15
 */

import { isStrictAddress } from "./mimeMessage.js";

export type MailProviderName = "ses" | "brevo" | "smtp";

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
  smtp: SmtpSettings | null;
  /** Remitente del sobre (MAIL FROM). Solo lo usa el proveedor SMTP. */
  envelopeFrom: string | null;
  pauseMicrosoft: boolean;
  forumCoordination: boolean;
  forumExcludedMembers: number[];
  forumQuietMinutes: number;
  /** FORUM_DB_HOST/USER/NAME presentes (la conexión de solo lectura al foro). */
  forumDbConfigured: boolean;
};

export type SmtpSettings = {
  socketPath: string | null;
  host: string;
  port: number;
  startTls: boolean;
  tlsServername: string | null;
  auth: { user: string; password: string } | null;
  timeoutMs: number;
  helo: string;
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
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
// Ruta absoluta simple (sin "..", espacios ni comillas).
const SOCKET_PATH = /^\/(?!.*\.\.)[A-Za-z0-9._\/-]{1,200}$/;

const readSmtp = (env: Env): SmtpSettings | null => {
  const socketPath = str(env, "MAIL_SMTP_SOCKET");
  const host = str(env, "MAIL_SMTP_HOST") ?? "127.0.0.1";
  if (socketPath && !SOCKET_PATH.test(socketPath)) return null;
  if (!HOSTNAME.test(host) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const user = str(env, "MAIL_SMTP_USER");
  const password = env.MAIL_SMTP_PASSWORD ?? "";
  const helo = str(env, "MAIL_SMTP_HELO") ?? "api.underc0de.net";
  const servername = str(env, "MAIL_SMTP_TLS_SERVERNAME");
  if (user && (!password || /[\r\n\0]/.test(user + password))) return null;
  return {
    socketPath,
    host,
    port: int(env, "MAIL_SMTP_PORT", 2525, 1, 65535),
    startTls: env.MAIL_SMTP_STARTTLS?.trim() === "true",
    tlsServername: servername && HOSTNAME.test(servername) ? servername : null,
    auth: user ? { user, password } : null,
    timeoutMs: int(env, "MAIL_SMTP_TIMEOUT_MS", 15000, 5000, 120000),
    helo: HOSTNAME.test(helo) ? helo : "api.underc0de.net",
  };
};

export const readMailConfig = (env: Env = process.env): MailConfig => {
  const providerRaw = str(env, "MAIL_PROVIDER")?.toLowerCase();
  const provider: MailProviderName | null =
    providerRaw === "ses" || providerRaw === "brevo" || providerRaw === "smtp" ? providerRaw : null;
  const envelopeFrom = str(env, "MAIL_SMTP_ENVELOPE_FROM");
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
    smtp: provider === "smtp" ? readSmtp(env) : null,
    // Si se configuró y es inválido, queda null (no se cae en silencio al MAIL_FROM_EMAIL).
    envelopeFrom: envelopeFrom
      ? isStrictAddress(envelopeFrom) ? envelopeFrom.toLowerCase() : null
      : fromEmail && isStrictAddress(fromEmail) ? fromEmail.toLowerCase() : null,
    pauseMicrosoft: env.MAIL_PAUSE_MICROSOFT?.trim() !== "false",
    // Activa por defecto cuando hay base del foro; con SMTP es obligatoria (ver missingForSending).
    forumCoordination:
      env.MAIL_FORUM_COORDINATION?.trim() !== "false" &&
      Boolean(str(env, "FORUM_DB_HOST") && str(env, "FORUM_DB_USER") && str(env, "FORUM_DB_NAME")),
    forumExcludedMembers: (env.MAIL_FORUM_EXCLUDED_MEMBERS ?? "98126,180758")
      .split(",")
      .map((v) => v.trim())
      .filter((v) => /^\d{1,9}$/.test(v))
      .map(Number),
    forumQuietMinutes: int(env, "MAIL_FORUM_QUIET_MINUTES", 15, 0, 240),
    forumDbConfigured: Boolean(str(env, "FORUM_DB_HOST") && str(env, "FORUM_DB_USER") && str(env, "FORUM_DB_NAME")),
  };
};

/** Qué falta para poder enviar (vacío = listo). Sin secretos: apto para mostrar en el panel. */
export const missingForSending = (config: MailConfig): string[] => {
  const missing: string[] = [];
  if (!config.enabled) missing.push("MAIL_SENDING_ENABLED=true (interruptor general, hoy apagado)");
  if (!config.provider) missing.push("MAIL_PROVIDER (ses, brevo o smtp)");
  if (config.provider === "ses" && !config.ses) missing.push("Credenciales de Amazon SES (MAIL_SES_*)");
  if (config.provider === "brevo" && !config.brevo) missing.push("MAIL_BREVO_API_KEY");
  if (config.provider === "smtp" && !config.smtp) missing.push("Relay SMTP válido (MAIL_SMTP_SOCKET o MAIL_SMTP_HOST/PORT)");
  if (config.provider === "smtp" && !config.envelopeFrom) missing.push("MAIL_SMTP_ENVELOPE_FROM");
  if (config.provider === "smtp" && !config.forumCoordination)
    missing.push(
      "Coordinación con el foro: con MAIL_PROVIDER=smtp hacen falta FORUM_DB_* y MAIL_FORUM_COORDINATION sin apagar (misma IP que los masivos del foro)",
    );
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
  forumCoordination: config.forumCoordination,
  pauseMicrosoft: config.provider === "smtp" && config.pauseMicrosoft,
  missing: missingForSending(config),
  ready: missingForSending(config).length === 0,
});
