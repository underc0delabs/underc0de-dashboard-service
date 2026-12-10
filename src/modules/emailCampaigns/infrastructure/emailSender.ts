import { MailConfig, missingForSending, readMailConfig } from "../core/mailConfig.js";
import { renderCampaignEmail, TemplateContent } from "../core/emailTemplate.js";
import { createUnsubscribeToken } from "../core/unsubscribeToken.js";
import { createMailProvider, MailProvider, MailProviderError } from "./mailProviders.js";
import { emailCampaignRepository as repo } from "./emailCampaignRepository.js";
import { forumMailCoordination as forum } from "./forumMailCoordination.js";
import { ForumRecipientInfo, ForumVolume, forumExclusionReason, isMicrosoftDomain, roomThisTick } from "../core/forumCoordination.js";

const MAX_ATTEMPTS = 3;

/** Mensaje de error para el log, sin direcciones de mail (un error de MySQL puede citar el SQL). */
const safeMessage = (error: unknown) =>
  (error instanceof Error ? error.message : "error").replace(/[^\s@<>"'`]+@[^\s@<>"'`]+/g, "<email>").slice(0, 200);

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
 * minuto y el tope diario (compartido con los masivos del foro si hay coordinación), las
 * bajas/rebotes/dominios excluidos del foro y su último envío a cada persona. Si el
 * proveedor pide frenar, devuelve lo no enviado a la cola.
 */
export const processEmailQueueTick = async (): Promise<{ sent: number; failed: number; skipped: number } | null> => {
  const config = readMailConfig();
  if (missingForSending(config).length) return null;
  const provider = createMailProvider(config);
  if (!provider) return null;

  await repo.failStaleClaims();
  const result = { sent: 0, failed: 0, skipped: 0 };

  // Coordinación con el foro (misma IP y mismos destinatarios). Si su base no responde, no se
  // manda este minuto: mejor frenar que mandarle a alguien dado de baja o recién contactado.
  let forumVolume: ForumVolume | null = null;
  if (config.forumCoordination) {
    try {
      const brake = await forum.brake();
      if (brake) {
        console.warn(`[EMAIL JOB] Freno del foro activo: ${brake}`);
        return result;
      }
      forumVolume = await forum.volume();
    } catch (error) {
      console.warn(`[EMAIL JOB] Base del foro no disponible, no se envía este minuto: ${safeMessage(error)}`);
      return result;
    }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const room = roomThisTick({
    ratePerMinute: config.ratePerMinute,
    dailyLimit: config.dailyLimit,
    appSentLast24h: await repo.sentInLast24h(),
    forum: forumVolume,
    nowSec,
    quietMinutes: config.forumQuietMinutes,
  });
  if (room <= 0) return result;

  const batch = await repo.claimBatch(room);
  if (!batch.length) {
    await repo.completeFinishedCampaigns();
    return result;
  }
  let forumInfo: Map<string, ForumRecipientInfo> | null = null;
  if (config.forumCoordination) {
    try {
      forumInfo = await forum.recipients(batch.map((d) => d.email));
    } catch (error) {
      for (const d of batch) await repo.markDelivery(d.id, "pending");
      console.warn(`[EMAIL JOB] No se pudo consultar el foro, la tanda vuelve a la cola: ${safeMessage(error)}`);
      return result;
    }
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
    if (config.provider === "smtp" && config.pauseMicrosoft && isMicrosoftDomain(delivery.email)) {
      await repo.markDelivery(delivery.id, "skipped", { error: "Microsoft en pausa (MAIL_PAUSE_MICROSOFT)" });
      result.skipped++;
      continue;
    }
    const forumReason = forumInfo
      ? forumExclusionReason(forumInfo.get(delivery.email.toLowerCase()) ?? { bounced: false, badDomainReason: null, member: null }, {
          nowSec,
          minDaysBetween: config.minDaysBetween,
          excludedMembers: config.forumExcludedMembers,
        })
      : null;
    if (forumReason) {
      await repo.markDelivery(delivery.id, "skipped", { error: forumReason });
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
