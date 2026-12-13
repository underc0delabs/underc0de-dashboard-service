import cron from "node-cron";
import { QueryTypes } from "sequelize";
import { sequelize } from "../server/DbConnection.js";
import { DependencyManager } from "../dependencyManager.js";
import type { INotificationDispatcher } from "../modules/notifications/core/NotificationDispatcher.js";
import { toPublicProfile } from "../modules/connections/core/helpers/publicProfile.js";
import {
  argentinaToday,
  birthdayParts,
  buildFriendBirthdayPush,
  isBirthdayToday,
  planFriendBirthdayPushes,
} from "../modules/connections/core/domain/birthdays.js";

/**
 * Push "Hoy cumple <amigo> 🎂" a cada usuario con amigos (amistad aceptada, sin
 * bloqueos) que cumplen hoy (hora de Argentina). Una sola push por usuario aunque
 * cumplan varios. Dedupe por (usuario, amigo, año) en "FriendBirthdayPushes": se
 * inserta la fila ANTES de mandar, así dos corridas no avisan dos veces.
 * Solo día y mes: el año de nacimiento no sale nunca.
 *
 * Diario 09:00 ART (FRIEND_BIRTHDAY_PUSH_CRON para cambiarlo). Se apaga con
 * FRIEND_BIRTHDAY_PUSH_DISABLED=true o NOTIFICATIONS_AUTO_DISABLED=true.
 */
export const MAX_RECIPIENTS_PER_RUN = 5000;

const isUniqueViolation = (error: any) =>
  error?.name === "SequelizeUniqueConstraintError" ||
  error?.parent?.code === "23505" ||
  error?.original?.code === "23505";

export const runFriendBirthdayPushes = async (
  dependencyManager: DependencyManager,
  options: { dryRun?: boolean; now?: Date } = {},
) => {
  const today = argentinaToday(options.now ?? new Date());

  const withBirthday = (await sequelize.query(
    `SELECT id, birthday FROM "Users" WHERE status = true AND birthday IS NOT NULL`,
    { type: QueryTypes.SELECT },
  )) as Array<{ id: unknown; birthday: unknown }>;
  const birthdayUserIds = new Set<number>();
  for (const row of withBirthday) {
    if (isBirthdayToday(birthdayParts(row.birthday), today)) birthdayUserIds.add(Number(row.id));
  }
  if (birthdayUserIds.size === 0) {
    return { date: today.iso, birthdays: 0, recipients: 0, sent: 0, dryRun: Boolean(options.dryRun), preview: [] };
  }
  const bIds = [...birthdayUserIds];

  // Amistades aceptadas con alguien que cumple hoy, sin bloqueo en ningún sentido.
  const friendships = (await sequelize.query(
    `SELECT c."requesterId" AS a, c."addresseeId" AS b
       FROM "UserConnections" c
      WHERE c.status = 'accepted'
        AND (c."requesterId" IN (:ids) OR c."addresseeId" IN (:ids))
        AND NOT EXISTS (
          SELECT 1 FROM "UserConnections" x
           WHERE x.status = 'blocked'
             AND ((x."requesterId" = c."requesterId" AND x."addresseeId" = c."addresseeId")
               OR (x."requesterId" = c."addresseeId" AND x."addresseeId" = c."requesterId")))`,
    { type: QueryTypes.SELECT, replacements: { ids: bIds } },
  )) as Array<{ a: unknown; b: unknown }>;
  const pairs = friendships.map((r) => ({ a: Number(r.a), b: Number(r.b) }));
  const involved = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
  if (involved.length === 0) {
    return { date: today.iso, birthdays: bIds.length, recipients: 0, sent: 0, dryRun: Boolean(options.dryRun), preview: [] };
  }

  const [users, already] = await Promise.all([
    sequelize.query(
      `SELECT id, username, name, lastname FROM "Users" WHERE status = true AND id IN (:ids)`,
      { type: QueryTypes.SELECT, replacements: { ids: involved } },
    ) as Promise<Array<{ id: unknown; username: string; name: string; lastname: string | null }>>,
    sequelize.query(
      `SELECT "userId", "friendUserId" FROM "FriendBirthdayPushes"
        WHERE year = :year AND "friendUserId" IN (:ids)`,
      { type: QueryTypes.SELECT, replacements: { year: today.year, ids: bIds } },
    ) as Promise<Array<{ userId: unknown; friendUserId: unknown }>>,
  ]);
  const names = new Map<number, string>();
  for (const u of users) {
    const p = toPublicProfile(u as any);
    names.set(p.id, p.displayName || p.username);
  }
  const plan = planFriendBirthdayPushes({
    friendships: pairs,
    birthdayUserIds,
    names,
    alreadySent: new Set(already.map((r) => `${Number(r.userId)}:${Number(r.friendUserId)}`)),
    activeUserIds: new Set(names.keys()),
  });

  const entries = [...plan.entries()].slice(0, MAX_RECIPIENTS_PER_RUN);
  if (options.dryRun) {
    return {
      date: today.iso,
      birthdays: bIds.length,
      recipients: entries.length,
      sent: 0,
      dryRun: true,
      // Como pro-checkout-reminder: sin ids de usuarios; solo textos de muestra.
      preview: entries.slice(0, 5).map(([userId, friends]) => {
        const req = buildFriendBirthdayPush(userId, friends, today.iso);
        return { title: req.title, body: req.body, friends: friends.length };
      }),
    };
  }

  const dispatcher = dependencyManager.resolve("notificationDispatcher") as INotificationDispatcher;
  let sent = 0;
  for (const [userId, friends] of entries) {
    // Reserva (usuario, amigo, año); si otra corrida ya la tomó, ese amigo no se repite.
    const reserved = [];
    for (const friend of friends) {
      try {
        await sequelize.query(
          `INSERT INTO "FriendBirthdayPushes" ("userId", "friendUserId", year, "createdAt")
           VALUES (:userId, :friendUserId, :year, NOW())`,
          { replacements: { userId, friendUserId: friend.userId, year: today.year } },
        );
        reserved.push(friend);
      } catch (error) {
        if (!isUniqueViolation(error)) {
          console.error("[BIRTHDAY PUSH] No se pudo registrar el aviso", error instanceof Error ? error.message : error);
        }
      }
    }
    if (reserved.length === 0) continue;
    try {
      const result = await dispatcher.dispatch(buildFriendBirthdayPush(userId, reserved, today.iso));
      if (!result.skipped) sent += 1;
    } catch (error) {
      console.error("[BIRTHDAY PUSH] No se pudo enviar", error instanceof Error ? error.message : error);
    }
  }
  return { date: today.iso, birthdays: bIds.length, recipients: entries.length, sent, dryRun: false, preview: [] };
};

export function startFriendBirthdayPushCron(dependencyManager: DependencyManager) {
  if (
    process.env.FRIEND_BIRTHDAY_PUSH_DISABLED === "true" ||
    process.env.NOTIFICATIONS_AUTO_DISABLED === "true"
  ) {
    console.info("[BIRTHDAY PUSH] Cron deshabilitado por entorno");
    return;
  }
  const expression = process.env.FRIEND_BIRTHDAY_PUSH_CRON?.trim() || "0 9 * * *";
  if (!cron.validate(expression)) {
    console.error("[BIRTHDAY PUSH] Expresión de cron inválida; no se registra", { expression });
    return;
  }
  let running = false;
  cron.schedule(
    expression,
    async () => {
      if (running) return;
      running = true;
      try {
        const result = await runFriendBirthdayPushes(dependencyManager);
        console.info(
          `[BIRTHDAY PUSH] ${result.date}: cumpleaños=${result.birthdays} destinatarios=${result.recipients} enviadas=${result.sent}`,
        );
      } catch (error) {
        console.error("[BIRTHDAY PUSH] Falló", error instanceof Error ? error.message : error);
      } finally {
        running = false;
      }
    },
    { timezone: "America/Argentina/Buenos_Aires" },
  );
  console.info(`[BIRTHDAY PUSH] Cron activo (${expression}, hora Argentina)`);
}
