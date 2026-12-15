import cron from "node-cron";
import { QueryTypes } from "sequelize";
import { sequelize } from "../server/DbConnection.js";
import { DependencyManager } from "../dependencyManager.js";
import {
  fetchForumMembersByIds,
  fetchMaxForumMessageId,
  fetchForumMembersAccess,
  fetchMessageAuthors,
  fetchMessageMentions,
  fetchNewForumMessages,
  isForumDbConfigured,
} from "../helpers/forumSmfDb.js";
import type { INotificationDispatcher } from "../modules/notifications/core/NotificationDispatcher.js";
import {
  buildForumActivityRequest,
  extractQuotedMessageIds,
  ForumMessageForScan,
  planForumActivityNotifications,
} from "../modules/notifications/core/forumActivity.js";
import type { IGamificationRepository } from "../modules/gamification/infrastructure/repository/GamificationRepository.js";
import { matchUsersToMembers } from "../modules/gamification/infrastructure/gateways/forumDbGateway.js";
import {
  BoardAccessRule,
  ForumMemberAccess,
  isPublicBoard,
  linkedMembersByUser,
  memberGroupsOf,
  toBoardAccessRule,
} from "../modules/notifications/core/forumBoardAccess.js";
import { ForumLinkRepository } from "../modules/forumLink/infrastructure/forumLinkRepository.js";

/**
 * Avisos push del foro ("te mencionaron", "te citaron", "te respondieron", "temas que
 * seguís"), leyendo los mensajes nuevos de la base del foro: cubre lo que se escribe
 * desde la web y desde la app sin tocar el código de SMF.
 *
 * - Cursor en "JobCursors": la primera vez arranca en el último mensaje (no avisa el
 *   historial). Avanza aunque un mensaje no genere avisos.
 * - Secciones públicas: como siempre. Secciones privadas/PRO (p. ej. la 288 del
 *   grupo 36): solo a destinatarios con cuenta del foro vinculada
 *   (ForumAccountLinks) cuyos grupos reales (id_group + additional_groups, contra
 *   member_groups / deny_member_groups; el grupo 1 ve todo) pueden ver la sección.
 *   Quien no tiene acceso no recibe nada (ni título ni autor). Se apaga con
 *   FORUM_REPLY_PUSH_PRIVATE_BOARDS=false (vuelve a solo públicas).
 * - Respeta las preferencias del usuario (tipo forum_reply → preferencia "forum").
 * - Enfriamiento por usuario y tema para no mandar un push por cada respuesta.
 *
 * Opt-in: FORUM_REPLY_PUSH_ENABLED=true. Cada 2 minutos.
 */
const CURSOR_KEY = "forum_reply_push";
const BATCH = 200;
const MAX_AGE_SECONDS = 6 * 60 * 60;
const COOLDOWN_MS = 10 * 60 * 1000;

const cooldown = new Map<string, number>();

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

const followersByTopic = async (topicIds: number[]) => {
  const map = new Map<number, number[]>();
  if (topicIds.length === 0) return map;
  const rows = (await sequelize.query(
    `SELECT ft."userId", ft."topicId" FROM "FollowedTopics" ft
       JOIN "Users" u ON u.id = ft."userId" AND u.status = true
      WHERE ft."topicId" IN (:topicIds)`,
    { type: QueryTypes.SELECT, replacements: { topicIds } },
  )) as Array<{ userId: unknown; topicId: unknown }>;
  for (const row of rows) {
    const topicId = Number(row.topicId);
    const list = map.get(topicId) ?? [];
    list.push(Number(row.userId));
    map.set(topicId, list);
  }
  return map;
};

export const runForumReplyScan = async (dependencyManager: DependencyManager) => {
  const cursor = await readCursor();
  if (cursor == null) {
    const start = await fetchMaxForumMessageId();
    await writeCursor(start);
    return { scanned: 0, sent: 0, cursor: start, initialized: true };
  }

  const includePrivate = process.env.FORUM_REPLY_PUSH_PRIVATE_BOARDS !== "false";
  const rows = await fetchNewForumMessages(cursor, BATCH, { includePrivate });
  if (rows.length === 0) return { scanned: 0, sent: 0, cursor, initialized: false };

  const messages: ForumMessageForScan[] = rows.map((r) => ({
    messageId: r.messageId,
    topicId: r.topicId,
    boardId: r.boardId,
    posterId: r.posterId,
    posterName: r.posterName,
    posterTime: r.posterTime,
    isFirst: r.isFirst,
    topicStarterId: r.topicStarterId,
    topicTitle: r.topicTitle,
    quotedMessageIds: extractQuotedMessageIds(r.body),
  }));

  const [quotedAuthors, mentions, followers] = await Promise.all([
    fetchMessageAuthors(messages.flatMap((m) => m.quotedMessageIds)),
    fetchMessageMentions(messages.map((m) => m.messageId)),
    followersByTopic([...new Set(messages.map((m) => m.topicId))]),
  ]);

  const memberIds = new Set<number>();
  for (const m of messages) {
    memberIds.add(m.posterId);
    memberIds.add(m.topicStarterId);
  }
  for (const id of quotedAuthors.values()) memberIds.add(id);
  for (const list of mentions.values()) list.forEach((id) => memberIds.add(id));
  const members = await fetchForumMembersByIds([...memberIds]);
  const repository = dependencyManager.resolve("gamificationRepository") as IGamificationRepository;
  const users = await repository.findUsersByForumIdentity(
    members.map((m) => m.memberName),
    members.map((m) => m.email),
  );
  const memberToUser = new Map<number, number>();
  for (const [userId, member] of matchUsersToMembers(users, members)) {
    memberToUser.set(member.memberId, userId);
  }

  // Permisos de las secciones del lote y, si hay alguna privada, el miembro
  // vinculado de cada posible destinatario con sus grupos.
  const boardRules = new Map<number, BoardAccessRule>();
  for (const r of rows) {
    if (!boardRules.has(r.boardId)) boardRules.set(r.boardId, toBoardAccessRule(r.boardMemberGroups, r.boardDenyGroups));
  }
  let linkedMemberByUser = new Map<number, number>();
  const memberAccess = new Map<number, ForumMemberAccess>();
  const hasPrivate = [...boardRules.values()].some((rule) => !isPublicBoard(rule));
  if (hasPrivate) {
    const privateTopics = new Set(
      messages.filter((m) => !isPublicBoard(boardRules.get(m.boardId ?? 0)!)).map((m) => m.topicId),
    );
    const candidates = new Set<number>(memberToUser.values());
    for (const topicId of privateTopics) for (const userId of followers.get(topicId) ?? []) candidates.add(userId);
    const links = await ForumLinkRepository().findByUsers([...candidates]);
    const access = await fetchForumMembersAccess([...links.values()].map((l) => l.forumMemberId));
    for (const m of access) {
      memberAccess.set(m.memberId, {
        memberId: m.memberId,
        groups: memberGroupsOf(m.idGroup, m.additionalGroups),
        isActivated: m.isActivated,
        registeredAt: m.registeredAt,
      });
    }
    linkedMemberByUser = linkedMembersByUser(links.values(), memberAccess);
  }

  const plan = planForumActivityNotifications({
    messages,
    quotedAuthors,
    mentions,
    followersByTopic: followers,
    memberToUser,
    nowUnix: Math.floor(Date.now() / 1000),
    maxAgeSeconds: MAX_AGE_SECONDS,
    boardRules,
    linkedMemberByUser,
    memberAccess,
  });

  const dispatcher = dependencyManager.resolve("notificationDispatcher") as INotificationDispatcher;
  let sent = 0;
  const now = Date.now();
  for (const [key, at] of cooldown) if (now - at > COOLDOWN_MS) cooldown.delete(key);
  for (const item of plan) {
    const key = `${item.userId}:${item.topicId}`;
    // Las menciones y citas siempre llegan; lo demás, como mucho una vez cada 10 minutos por tema.
    if ((item.kind === "reply" || item.kind === "follow") && cooldown.has(key)) continue;
    try {
      const result = await dispatcher.dispatch(buildForumActivityRequest(item));
      if (!result.skipped) {
        sent += 1;
        cooldown.set(key, now);
      }
    } catch (error) {
      console.error("[FORUM-PUSH] No se pudo enviar un aviso", error instanceof Error ? error.message : error);
    }
  }

  const next = Math.max(cursor, ...rows.map((r) => r.messageId));
  await writeCursor(next);
  return { scanned: rows.length, sent, cursor: next, initialized: false };
};

export function startForumReplyPushCron(dependencyManager: DependencyManager) {
  if (process.env.FORUM_REPLY_PUSH_ENABLED !== "true") return;
  if (!isForumDbConfigured()) {
    console.warn("[FORUM-PUSH] FORUM_DB_* no configurado: avisos del foro desactivados");
    return;
  }
  let running = false;
  const execute = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runForumReplyScan(dependencyManager);
      if (result.initialized) {
        console.info(`[FORUM-PUSH] Cursor inicial en el mensaje ${result.cursor}`);
      } else if (result.scanned) {
        console.info(`[FORUM-PUSH] mensajes=${result.scanned} avisos=${result.sent} cursor=${result.cursor}`);
      }
    } catch (error) {
      console.error("[FORUM-PUSH] Falló el barrido", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  cron.schedule("*/2 * * * *", execute);
  console.info("[FORUM-PUSH] Avisos del foro activos (cada 2 minutos)");
}
