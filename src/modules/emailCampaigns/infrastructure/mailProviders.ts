import { MailConfig } from "../core/mailConfig.js";
import { signV4, toAmzDate } from "../core/sigv4.js";

/**
 * Envío por la API HTTPS del proveedor (sin SMTP ni dependencias nuevas). Los errores
 * nunca incluyen credenciales; "retryable" = el proveedor pidió frenar (429/5xx/red).
 */

export type OutgoingMail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
};

/**
 * retry     el proveedor rechazó sin enviar y pidió reintentar (429, 5xx): vuelve a la cola, con tope de intentos.
 * unknown   timeout o corte de red: no se sabe si salió, así que NO se reenvía (evita duplicados).
 * account   problema de la cuenta (401/403, envío pausado, sandbox): se pausa la campaña entera.
 * recipient rechazo de ese destinatario: se marca fallido.
 */
export type MailErrorKind = "retry" | "unknown" | "account" | "recipient";

export class MailProviderError extends Error {
  constructor(message: string, readonly kind: MailErrorKind) {
    super(message);
  }
}

/** Saca direcciones de email de los mensajes del proveedor antes de guardarlos o loguearlos. */
const redact = (text: string) => text.replace(/[^\s@<>"']+@[^\s@<>"']+/g, "<email>");

export type MailProvider = { send: (mail: OutgoingMail) => Promise<{ messageId: string | null }> };

const TIMEOUT_MS = 15_000;

const post = async (url: string, headers: Record<string, string>, body: string) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { method: "POST", headers, body, signal: controller.signal, redirect: "error" });
  } catch (error) {
    throw new MailProviderError(`Red: ${error instanceof Error ? error.name : "error"} (resultado desconocido)`, "unknown");
  } finally {
    clearTimeout(timer);
  }
};

const failFromResponse = async (provider: string, res: Response): Promise<never> => {
  let detail = "";
  try {
    const body: any = await res.json();
    detail = redact(String(body?.message ?? body?.Message ?? body?.code ?? "")).slice(0, 200);
  } catch {
    /* sin cuerpo */
  }
  const accountLevel =
    res.status === 401 ||
    res.status === 403 ||
    /AccountSendingPaused|SendingPaused|sandbox|not verified|unauthori[sz]ed|forbidden|suspended|credit/i.test(detail);
  const kind: MailErrorKind = accountLevel ? "account" : res.status === 429 || res.status >= 500 ? "retry" : "recipient";
  throw new MailProviderError(`${provider} ${res.status}${detail ? `: ${detail}` : ""}`, kind);
};

const fromHeader = (config: MailConfig) => `"${config.fromName}" <${config.fromEmail}>`;

const sesProvider = (config: MailConfig): MailProvider => {
  const ses = config.ses!;
  const host = `email.${ses.region}.amazonaws.com`;
  const path = "/v2/email/outbound-emails";
  return {
    async send(mail) {
      const payload: any = {
        FromEmailAddress: fromHeader(config),
        Destination: { ToAddresses: [mail.to] },
        Content: {
          Simple: {
            Subject: { Data: mail.subject, Charset: "UTF-8" },
            Body: { Html: { Data: mail.html, Charset: "UTF-8" }, Text: { Data: mail.text, Charset: "UTF-8" } },
            Headers: Object.entries(mail.headers).map(([Name, Value]) => ({ Name, Value })),
          },
        },
      };
      if (config.replyTo) payload.ReplyToAddresses = [config.replyTo];
      if (ses.configurationSet) payload.ConfigurationSetName = ses.configurationSet;
      const body = JSON.stringify(payload);
      const amzDate = toAmzDate(new Date());
      const { authorization } = signV4({
        method: "POST",
        host,
        path,
        headers: { "content-type": "application/json" },
        body,
        region: ses.region,
        service: "ses",
        accessKeyId: ses.accessKeyId,
        secretAccessKey: ses.secretAccessKey,
        amzDate,
      });
      const res = await post(
        `https://${host}${path}`,
        { "content-type": "application/json", "x-amz-date": amzDate, authorization },
        body,
      );
      if (!res.ok) return failFromResponse("SES", res);
      const json: any = await res.json().catch(() => ({}));
      return { messageId: typeof json?.MessageId === "string" ? json.MessageId.slice(0, 200) : null };
    },
  };
};

const brevoProvider = (config: MailConfig): MailProvider => {
  const { apiKey } = config.brevo!;
  return {
    async send(mail) {
      const payload: any = {
        sender: { name: config.fromName, email: config.fromEmail },
        to: [{ email: mail.to }],
        subject: mail.subject,
        htmlContent: mail.html,
        textContent: mail.text,
        headers: mail.headers,
      };
      if (config.replyTo) payload.replyTo = { email: config.replyTo };
      const res = await post(
        "https://api.brevo.com/v3/smtp/email",
        { "content-type": "application/json", accept: "application/json", "api-key": apiKey },
        JSON.stringify(payload),
      );
      if (!res.ok) return failFromResponse("Brevo", res);
      const json: any = await res.json().catch(() => ({}));
      return { messageId: typeof json?.messageId === "string" ? json.messageId.slice(0, 200) : null };
    },
  };
};

/** Devuelve el proveedor solo si el envío está habilitado y configurado; si no, null. */
export const createMailProvider = (config: MailConfig): MailProvider | null => {
  if (!config.enabled || !config.fromEmail) return null;
  if (config.provider === "ses" && config.ses) return sesProvider(config);
  if (config.provider === "brevo" && config.brevo) return brevoProvider(config);
  return null;
};
