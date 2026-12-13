import cron from "node-cron";
import { QueryTypes } from "sequelize";
import { sequelize } from "../server/DbConnection.js";
import { DependencyManager } from "../dependencyManager.js";
import { isForumDbConfigured } from "../helpers/forumSmfDb.js";
import { plainInline } from "../modules/forumBrowse/core/domain/forumText.js";
import type { INotificationDispatcher } from "../modules/notifications/core/NotificationDispatcher.js";
import { buildPrivateMessagePush } from "../modules/messages/core/domain/privateMessagePush.js";
import { SmfPmGateway, type IPmGateway } from "../modules/messages/infrastructure/smfPmGateway.js";
import { SocialLookups, type ISocialLookups } from "../modules/messages/infrastructure/socialLookups.js";

/**
 * Push de PMs nuevos que llegan desde el foro web (o desde cualquier lado) a quien
 * tiene cuenta de la app. Lee personal_messages con un cursor en "JobCursors" (la
 * primera vez arranca en el último PM: no avisa el historial).
 *
 * - Destinatario = cuenta vinculada en ForumAccountLinks (nunca por email ni nombre).
 * - Misma push y misma dedupeKey que el envío desde la app: lo ya avisado no se repite.
 * - Respeta preferencias (private_message → categoría "forum") y bloqueos entre cuentas.
 * - Tope de avisos por destinatario y corrida (contra ráfagas de PMs).
 *
 * Opt-in: PRIVATE_MESSAGE_PUSH_ENABLED=true. Cada minuto.
 */
const CURSOR_KEY = "private_message_push";
const BATCH = 200;
const MAX_AGE_SECONDS = 6 * 60 * 60;
export const MAX_PUSHES_PER_RECIPIENT_PER_RUN = 5;

const readCursor = async (): Promise<number | null> => {
  const rows = (await sequelize.query(`SELECT value FROM "JobCursors" WHERE key = :key`, {
    type: QueryTypes.SELECT,
    replacements: { key: CURSOR_KEY },
  })) as Array<{ value: unknown }>;
  return rows.length ? Number(rows[0].value) : null;
};

const writeCursor = async (value: number) => {
  const [, updated] = (await sequelize.query(
    `UPDATE "JobCursors" SET value = :value, "updatedAt" = NOW() WHERE key = :key`,
    { replacements: { key: CURSOR_KEY, value } },
  )) as [unknown, unknown];
  const count = typeof updated === "number" ? updated : Number((updated as { rowCount?: number })?.rowCount ?? 0);
  if (count === 0) {
    await sequelize.query(
      `INSERT INTO "JobCursors" (key, value, "updatedAt")
       SELECT :key, :value, NOW() WHERE NOT EXISTS (SELECT 1 FROM "JobCursors" WHERE key = :key)`,
      { replacements: { key: CURSOR_KEY, value } },
    );
  }
};

export const runPrivateMessageScan = async (deps: {
  pm: IPmGateway;
  social: ISocialLookups;
  dispatcher: INotificationDispatcher;
  nowUnix?: number;
}) => {
  const cursor = await readCursor();
  if (cursor == null) {
    const start = await deps.pm.maxPmId();
    await writeCursor(start);
    return { scanned: 0, sent: 0, cursor: start, initialized: true };
  }

  const pms = await deps.pm.listNewPms(cursor, BATCH);
  if (pms.length === 0) return { scanned: 0, sent: 0, cursor, initialized: false };

  const recipientMembers = pms.flatMap((p) => p.recipientIds.filter((id) => id !== p.fromMemberId));
  const senderMembers = pms.map((p) => p.fromMemberId).filter((id) => id > 0);
  const [recipients, senderUsers, senderCards] = await Promise.all([
    deps.social.appUsersByMembers(recipientMembers),
    deps.social.appUsersByMembers(senderMembers),
    deps.pm.members(senderMembers),
  ]);

  const nowUnix = deps.nowUnix ?? Math.floor(Date.now() / 1000);
  const perRecipient = new Map<number, number>();
  let sent = 0;
  for (const pm of pms) {
    if (pm.fromMemberId <= 0 || nowUnix - pm.msgtime > MAX_AGE_SECONDS) continue;
    const senderUser = senderUsers.get(pm.fromMemberId);
    // Nombre público del foro; el de la app solo si son amigos (no se revela quién usa la app).
    const forumName =
      plainInline(senderCards.get(pm.fromMemberId)?.realName ?? "", 60) ||
      plainInline(senderCards.get(pm.fromMemberId)?.memberName ?? "", 60);
    for (const memberId of new Set(pm.recipientIds)) {
      if (memberId === pm.fromMemberId) continue;
      const recipient = recipients.get(memberId);
      if (!recipient) continue;
      if ((perRecipient.get(recipient.userId) ?? 0) >= MAX_PUSHES_PER_RECIPIENT_PER_RUN) continue;
      try {
        if (senderUser && (await deps.social.isBlockedBetween(senderUser.userId, recipient.userId))) continue;
        const senderName =
          senderUser && (await deps.social.areFriends(senderUser.userId, recipient.userId))
            ? senderUser.displayName || forumName
            : forumName;
        const result = await deps.dispatcher.dispatch(
          buildPrivateMessagePush({
            pmId: pm.pmId,
            recipientUserId: recipient.userId,
            senderMemberId: pm.fromMemberId,
            senderName,
            body: pm.body,
          }),
        );
        if (!result.skipped) {
          sent += 1;
          perRecipient.set(recipient.userId, (perRecipient.get(recipient.userId) ?? 0) + 1);
        }
      } catch (error) {
        console.error("[PM-PUSH] No se pudo enviar un aviso", error instanceof Error ? error.message : error);
      }
    }
  }

  const next = Math.max(cursor, ...pms.map((p) => p.pmId));
  await writeCursor(next);
  return { scanned: pms.length, sent, cursor: next, initialized: false };
};

export function startPrivateMessagePushCron(dependencyManager: DependencyManager) {
  if (process.env.PRIVATE_MESSAGE_PUSH_ENABLED !== "true") return;
  if (!isForumDbConfigured()) {
    console.warn("[PM-PUSH] FORUM_DB_* no configurado: avisos de mensajes privados desactivados");
    return;
  }
  const deps = {
    pm: SmfPmGateway(),
    social: SocialLookups(),
    dispatcher: dependencyManager.resolve("notificationDispatcher") as INotificationDispatcher,
  };
  let running = false;
  const execute = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runPrivateMessageScan(deps);
      if (result.initialized) {
        console.info(`[PM-PUSH] Cursor inicial en el PM ${result.cursor}`);
      } else if (result.scanned) {
        console.info(`[PM-PUSH] pms=${result.scanned} avisos=${result.sent} cursor=${result.cursor}`);
      }
    } catch (error) {
      console.error("[PM-PUSH] Falló el barrido", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  cron.schedule("* * * * *", execute);
  console.info("[PM-PUSH] Avisos de mensajes privados activos (cada minuto)");
}
