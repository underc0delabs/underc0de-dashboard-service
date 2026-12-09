import { MailConfig, missingForSending, readMailConfig } from "../core/mailConfig.js";
import { renderCampaignEmail, TemplateContent } from "../core/emailTemplate.js";
import { createUnsubscribeToken } from "../core/unsubscribeToken.js";
import { createMailProvider, MailProvider, MailProviderError } from "./mailProviders.js";
import { emailCampaignRepository as repo } from "./emailCampaignRepository.js";

const MAX_ATTEMPTS = 3;

export const unsubscribeUrlFor = (config: MailConfig, deliveryId: number) =>
  `${config.publicBaseUrl}/api/v1/mail/unsubscribe?t=${createUnsubscribeToken(config.unsubscribeSecret!, deliveryId)}`;

const buildMail = (
  config: MailConfig,
  content: TemplateContent,
  to: string,
  firstName: string | null,
  deliveryId: number,
) => {
  const unsubscribeUrl = unsubscribeUrlFor(config, deliveryId);
  const rendered = renderCampaignEmail(content, {
    firstName,
    unsubscribeUrl,
    footerAddress: config.footerAddress,
    appStoreUrl: config.appStoreUrl,
    playStoreUrl: config.playStoreUrl,
  });
  return {
    to,
    ...rendered,
    headers: {
      // Baja en un clic (RFC 8058): Gmail y Yahoo lo exigen a los remitentes masivos.
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
};

/** Vista previa sin enviar: usa un enlace de baja de prueba. */
export const previewEmail = (content: TemplateContent, firstName: string | null = "Ana") => {
  const config = readMailConfig();
  const base = config.publicBaseUrl ?? "https://api.underc0de.net";
  return renderCampaignEmail(content, {
    firstName,
    unsubscribeUrl: `${base}/api/v1/mail/unsubscribe?t=prueba`,
    footerAddress: config.footerAddress,
    appStoreUrl: config.appStoreUrl,
    playStoreUrl: config.playStoreUrl,
  });
};

export class SendingDisabledError extends Error {
  constructor(readonly missing: string[]) {
    super("El envío de mails no está habilitado");
  }
}

const requireProvider = (config: MailConfig): MailProvider => {
  const missing = missingForSending(config);
  const provider = missing.length ? null : createMailProvider(config);
  if (!provider) throw new SendingDisabledError(missing.length ? missing : ["Proveedor no disponible"]);
  return provider;
};

/** Un mail de prueba a una dirección (deliveryId 0: el enlace de baja no da de baja a nadie). */
export const sendTestEmail = async (content: TemplateContent, to: string, firstName: string | null) => {
  const config = readMailConfig();
  const provider = requireProvider(config);
  const mail = buildMail(config, content, to, firstName, 0);
  return provider.send({ ...mail, subject: `[PRUEBA] ${mail.subject}` });
};

/**
 * Un paso del envío (lo llama el cron cada minuto): respeta el interruptor, el ritmo por
 * minuto y el tope diario. Si el proveedor pide frenar, devuelve lo no enviado a la cola.
 */
export const processEmailQueueTick = async (): Promise<{ sent: number; failed: number; skipped: number } | null> => {
  const config = readMailConfig();
  if (missingForSending(config).length) return null;
  const provider = createMailProvider(config);
  if (!provider) return null;

  await repo.failStaleClaims();
  const room = Math.min(config.ratePerMinute, config.dailyLimit - (await repo.sentInLast24h()));
  const result = { sent: 0, failed: 0, skipped: 0 };
  if (room <= 0) return result;

  const batch = await repo.claimBatch(room);
  if (!batch.length) {
    await repo.completeFinishedCampaigns();
    return result;
  }
  const campaigns = await repo.campaignsByIds([...new Set(batch.map((d) => d.campaignId))]);
  const names = await repo.firstNames(batch.map((d) => d.userId).filter((id): id is number => id != null));

  for (let i = 0; i < batch.length; i++) {
    const delivery = batch[i];
    const campaign = campaigns.get(delivery.campaignId);
    if (!campaign || campaign.status !== "sending") {
      await repo.markDelivery(delivery.id, "pending");
      continue;
    }
    if (await repo.isUnsubscribed(delivery.email)) {
      await repo.markDelivery(delivery.id, "skipped", { error: "dado de baja" });
      result.skipped++;
      continue;
    }
    if (await repo.sentRecently(delivery.email, config.minDaysBetween, delivery.id)) {
      await repo.markDelivery(delivery.id, "skipped", { error: "recibió otro mail hace poco" });
      result.skipped++;
      continue;
    }
    try {
      const mail = buildMail(config, campaign, delivery.email, names.get(delivery.userId ?? -1) ?? null, Number(delivery.id));
      const { messageId } = await provider.send(mail);
      await repo.markDelivery(delivery.id, "sent", { messageId });
      result.sent++;
    } catch (error) {
      const message = error instanceof Error ? error.message : "error";
      const kind = error instanceof MailProviderError ? error.kind : "recipient";
      if (kind === "account") {
        // La cuenta no puede enviar: no quemar la campaña. Todo vuelve a la cola y se pausa.
        for (const rest of batch.slice(i)) await repo.markDelivery(rest.id, "pending");
        await repo.pauseAllSending();
        console.error(`[EMAIL JOB] Campañas pausadas por un problema de la cuenta del proveedor: ${message}`);
        break;
      }
      if (kind === "retry") {
        // El proveedor pidió frenar sin enviar: esta suma un intento; las que faltan vuelven sin cambios.
        const exhausted = delivery.attempts + 1 >= MAX_ATTEMPTS;
        await repo.markDelivery(delivery.id, exhausted ? "failed" : "pending", { error: message, countAttempt: true });
        if (exhausted) result.failed++;
        for (const rest of batch.slice(i + 1)) await repo.markDelivery(rest.id, "pending");
        console.warn(`[EMAIL JOB] El proveedor pidió frenar: ${message}`);
        break;
      }
      // "unknown" (timeout) y "recipient": no se reenvía.
      await repo.markDelivery(delivery.id, "failed", { error: message, countAttempt: true });
      result.failed++;
    }
  }
  await repo.completeFinishedCampaigns();
  return result;
};
