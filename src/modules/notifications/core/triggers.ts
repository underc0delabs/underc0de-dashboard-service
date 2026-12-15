import type { DomainEvent } from "../../../helpers/domainEvents.js";
import type {
  DispatchRequest,
  INotificationDispatcher,
} from "./NotificationDispatcher.js";

/**
 * Disparadores automáticos: arman las notificaciones a partir de sorteos, comercios y
 * eventos. Cada envío lleva una dedupeKey, así un reintento, un job que corre de nuevo
 * o dos instancias en paralelo no duplican la notificación.
 */

export const ARGENTINA_TZ = "America/Argentina/Buenos_Aires";
export const CLOSING_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Si el sorteo se publicó hace menos que esto, el aviso de "nuevo" ya alcanza. */
export const CLOSING_MIN_AGE_AFTER_PUBLISH_MS = 12 * 60 * 60 * 1000;

export type RaffleInfo = {
  id: string;
  title: string;
  status: string;
  participationDeadline: Date;
  publishedAt: Date | null;
  proOnly: boolean;
  allowedCountry: string | null;
  allowedProvince: string | null;
  visibleInApp: boolean;
};

export type MerchantInfo = {
  id: number | string;
  name: string;
  status: boolean;
  usersDisccount?: number | null;
  usersProDisccount?: number | null;
};

export type EventInfo = {
  id: string;
  title: string | null;
  startDate: string;
  startTime: string | null;
  place: string | null;
  modality: string | null;
};

/** Lecturas que necesitan los disparadores (sorteos, comercios, eventos). */
export interface NotificationSources {
  findRaffle(id: string): Promise<RaffleInfo | null>;
  /** Sorteos publicados, visibles, con cierre en (now, until]. */
  listPublishedRafflesClosingBetween(now: Date, until: Date): Promise<RaffleInfo[]>;
  listRaffleParticipantIds(raffleId: string): Promise<number[]>;
  findMerchant(id: string): Promise<MerchantInfo | null>;
  /** Eventos visibles en la app que empiezan en esa fecha (YYYY-MM-DD). */
  listVisibleEventsStartingOn(date: string): Promise<EventInfo[]>;
  /** Nombre público (nombre y apellido, o usuario) de una cuenta activa; null si no existe. */
  findActiveUserDisplayName(userId: number): Promise<string | null>;
  /** Usuario activo de la app que corresponde a un usuario del foro (email o nombre). */
  findAppUserIdByForumIdentity(identity: {
    email?: string | null;
    username?: string | null;
  }): Promise<number | null>;
}

/** Aviso que manda api-foro cuando alguien responde un topic (ver docs/NOTIFICACIONES-PUSH.md). */
export type ForumReplyInput = {
  messageId: string;
  topicId: string;
  topicTitle?: string | null;
  recipientEmail?: string | null;
  recipientUsername?: string | null;
  authorName?: string | null;
  authorEmail?: string | null;
};

const datePartsInTz = (date: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: Number(get("hour")),
    minute: get("minute"),
  };
};

/** Fecha (YYYY-MM-DD) de mañana en Argentina. */
export const tomorrowInArgentina = (now: Date): string => {
  const p = datePartsInTz(now, ARGENTINA_TZ);
  const base = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
  base.setUTCDate(base.getUTCDate() + 1);
  return base.toISOString().slice(0, 10);
};

export const hourInArgentina = (now: Date): number =>
  datePartsInTz(now, ARGENTINA_TZ).hour;

/** "dd/MM HH:mm" en hora de Argentina. */
export const formatArgentinaDateTime = (date: Date): string => {
  const p = datePartsInTz(date, ARGENTINA_TZ);
  return `${p.day}/${p.month} ${String(p.hour).padStart(2, "0")}:${p.minute}`;
};

const truncate = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const raffleAudience = (raffle: RaffleInfo) => ({
  kind: raffle.proOnly ? ("pro" as const) : ("all" as const),
  country: raffle.allowedCountry,
  province: raffle.allowedProvince,
});

export const buildRaffleNewRequest = (raffle: RaffleInfo): DispatchRequest => ({
  type: "raffle_new",
  title: truncate(`Nuevo sorteo: ${raffle.title}`, 120),
  body: `Participá desde la app antes del ${formatArgentinaDateTime(
    raffle.participationDeadline,
  )}.`,
  targetId: raffle.id,
  audience: raffleAudience(raffle),
  source: "auto",
  dedupeKey: `raffle_new:${raffle.id}`,
});

export const buildRaffleClosingRequest = (
  raffle: RaffleInfo,
  participantIds: number[],
): DispatchRequest => ({
  type: "raffle_closing",
  title: "Último día para participar",
  body: truncate(
    `El sorteo "${raffle.title}" cierra el ${formatArgentinaDateTime(
      raffle.participationDeadline,
    )}. ¡Sumate!`,
    200,
  ),
  targetId: raffle.id,
  audience: { ...raffleAudience(raffle), excludeUserIds: participantIds },
  source: "auto",
  dedupeKey: `raffle_closing:${raffle.id}`,
});

/**
 * Resultado: al ganador un aviso propio; al resto de los participantes, que ya hay
 * resultado. En un re-sorteo solo se avisa al nuevo ganador.
 */
export const buildRaffleResultRequests = (params: {
  raffle: RaffleInfo;
  winnerUserId: number;
  drawNumber: number;
  participantIds: number[];
  redraw: boolean;
}): DispatchRequest[] => {
  const { raffle, winnerUserId, drawNumber, participantIds, redraw } = params;
  const requests: DispatchRequest[] = [
    {
      type: "raffle_result",
      title: "¡Ganaste el sorteo!",
      body: truncate(
        `Saliste sorteado en "${raffle.title}". Entrá a la app para reclamar el premio.`,
        200,
      ),
      targetId: raffle.id,
      audience: { kind: "users", userIds: [winnerUserId] },
      data: { winner: true, drawNumber },
      source: "auto",
      dedupeKey: `raffle_result:${raffle.id}:${drawNumber}:winner`,
    },
  ];
  const others = participantIds.filter((id) => id !== winnerUserId);
  if (!redraw && others.length > 0) {
    requests.push({
      type: "raffle_result",
      title: "Ya hay ganador",
      body: truncate(
        `Se sorteó "${raffle.title}". Entrá a la app para ver el resultado.`,
        200,
      ),
      targetId: raffle.id,
      audience: { kind: "users", userIds: others },
      data: { winner: false, drawNumber },
      source: "auto",
      dedupeKey: `raffle_result:${raffle.id}:${drawNumber}:participants`,
    });
  }
  return requests;
};

export const buildBenefitNewRequest = (merchant: MerchantInfo): DispatchRequest => {
  const pro = Number(merchant.usersProDisccount) || 0;
  const all = Number(merchant.usersDisccount) || 0;
  const discount =
    all > 0
      ? ` con ${all}% de descuento`
      : pro > 0
        ? ` con ${pro}% de descuento para miembros PRO`
        : "";
  return {
    type: "benefit_new",
    title: "Nuevo beneficio",
    body: truncate(`Sumamos a ${merchant.name}${discount}. Miralo en Beneficios.`, 200),
    targetId: String(merchant.id),
    audience: { kind: "all" },
    source: "auto",
    dedupeKey: `benefit_new:${merchant.id}`,
  };
};

/** Ventana de deduplicación de amistades: el mismo par no recibe otro aviso igual en 7 días. */
export const FRIEND_PUSH_WINDOW_DAYS = 7;
/** Tope de avisos de solicitud por remitente y día (contra spam de solicitudes masivas). */
export const FRIEND_REQUEST_PUSHES_PER_SENDER_PER_DAY = 20;

const friendWindow = (now: Date) =>
  Math.floor(now.getTime() / (FRIEND_PUSH_WINDOW_DAYS * 24 * 60 * 60 * 1000));

/**
 * Solicitud de amistad: aviso al destinatario. Mandar, cancelar y volver a mandar no
 * repite el aviso dentro de la ventana (dedupeKey por par y ventana de 7 días).
 */
export const buildFriendRequestRequest = (input: {
  requesterId: number;
  addresseeId: number;
  requesterName: string;
  now: Date;
}): DispatchRequest => ({
  type: "friend_request",
  title: "Nueva solicitud de amistad",
  body: truncate(`${input.requesterName} quiere ser tu amigo en Underc0de.`, 200),
  targetId: String(input.requesterId),
  audience: { kind: "users", userIds: [input.addresseeId] },
  pushData: { userId: String(input.requesterId) },
  source: "auto",
  dedupeKey: `friend_request:${input.requesterId}:${input.addresseeId}:${friendWindow(input.now)}`,
});

/** Solicitud aceptada: aviso a quien la mandó. */
export const buildFriendAcceptedRequest = (input: {
  requesterId: number;
  addresseeId: number;
  addresseeName: string;
  now: Date;
}): DispatchRequest => ({
  type: "friend_accepted",
  title: "Solicitud de amistad aceptada",
  body: truncate(`${input.addresseeName} aceptó tu solicitud. Ya son amigos.`, 200),
  targetId: String(input.addresseeId),
  audience: { kind: "users", userIds: [input.requesterId] },
  pushData: { userId: String(input.addresseeId) },
  source: "auto",
  dedupeKey: `friend_accepted:${input.requesterId}:${input.addresseeId}:${friendWindow(input.now)}`,
});

export const buildForumReplyRequest = (
  input: ForumReplyInput,
  recipientUserId: number,
): DispatchRequest => {
  const author = input.authorName?.trim() || "Alguien";
  const topic = input.topicTitle?.trim();
  return {
    type: "forum_reply",
    title: "Nueva respuesta en el foro",
    body: truncate(
      topic ? `${author} respondió en "${topic}".` : `${author} respondió tu tema.`,
      200,
    ),
    targetId: input.topicId,
    audience: { kind: "users", userIds: [recipientUserId] },
    data: { messageId: input.messageId },
    source: "auto",
    dedupeKey: `forum_reply:${input.messageId}`,
  };
};

export const buildEventReminderRequest = (event: EventInfo): DispatchRequest => {
  const details = [
    event.startTime ? `a las ${event.startTime}` : null,
    event.place ? `en ${event.place}` : event.modality ? `(${event.modality})` : null,
  ]
    .filter(Boolean)
    .join(" ");
  const name = event.title?.trim() || "Evento de Underc0de";
  return {
    type: "event_reminder",
    title: truncate(`Mañana: ${name}`, 120),
    body: details ? `Te esperamos mañana ${details}.` : "Te esperamos mañana.",
    targetId: event.id,
    audience: { kind: "all" },
    source: "auto",
    // Con la fecha: si el evento se reprograma, se vuelve a recordar.
    dedupeKey: `event_reminder:${event.id}:${event.startDate}`,
  };
};

/** El sorteo cierra dentro de 24 h y no se publicó recién (para no mandar dos avisos juntos). */
export const shouldSendClosingReminder = (raffle: RaffleInfo, nowMs: number): boolean => {
  const deadlineMs = raffle.participationDeadline.getTime();
  if (!Number.isFinite(deadlineMs)) return false;
  if (deadlineMs <= nowMs || deadlineMs - nowMs > CLOSING_WINDOW_MS) return false;
  if (raffle.status !== "published" || !raffle.visibleInApp) return false;
  const publishedMs = raffle.publishedAt?.getTime();
  if (publishedMs != null && nowMs - publishedMs < CLOSING_MIN_AGE_AFTER_PUBLISH_MS) {
    return false;
  }
  return true;
};

export type TriggerOptions = {
  now?: () => Date;
  /** Hora (Argentina) desde la que se mandan los recordatorios de eventos. */
  eventReminderHour?: number;
  logger?: Pick<Console, "info" | "warn" | "error">;
};

export const NotificationTriggers = (
  dispatcher: INotificationDispatcher,
  sources: NotificationSources,
  options: TriggerOptions = {},
) => {
  const now = options.now ?? (() => new Date());
  const logger = options.logger ?? console;
  const reminderHour = options.eventReminderHour ?? 10;

  const run = async (requests: DispatchRequest[]) => {
    let sent = 0;
    for (const request of requests) {
      const result = await dispatcher.dispatch(request);
      if (!result.skipped) sent += 1;
    }
    return sent;
  };

  const onRafflePublished = async (raffleId: string) => {
    const raffle = await sources.findRaffle(raffleId);
    if (!raffle || raffle.status !== "published" || !raffle.visibleInApp) return 0;
    if (raffle.participationDeadline.getTime() <= now().getTime()) return 0;
    return run([buildRaffleNewRequest(raffle)]);
  };

  const onRaffleDrawn = async (event: {
    raffleId: string;
    winnerUserId: number;
    drawNumber: number;
    redraw: boolean;
  }) => {
    const raffle = await sources.findRaffle(event.raffleId);
    if (!raffle) return 0;
    const participantIds = event.redraw
      ? []
      : await sources.listRaffleParticipantIds(event.raffleId);
    return run(
      buildRaffleResultRequests({
        raffle,
        winnerUserId: event.winnerUserId,
        drawNumber: event.drawNumber,
        participantIds,
        redraw: event.redraw,
      }),
    );
  };

  const onMerchantActivated = async (merchantId: string) => {
    const merchant = await sources.findMerchant(merchantId);
    if (!merchant || merchant.status === false || !merchant.name?.trim()) return 0;
    return run([buildBenefitNewRequest(merchant)]);
  };

  // Avisos de solicitud por remitente en el día (en memoria: hay una sola instancia).
  const friendRequestCounts = new Map<string, number>();
  const takeFriendRequestSlot = (requesterId: number) => {
    const day = now().toISOString().slice(0, 10);
    for (const key of friendRequestCounts.keys()) {
      if (!key.endsWith(`:${day}`)) friendRequestCounts.delete(key);
    }
    const key = `${requesterId}:${day}`;
    const used = friendRequestCounts.get(key) ?? 0;
    if (used >= FRIEND_REQUEST_PUSHES_PER_SENDER_PER_DAY) return false;
    friendRequestCounts.set(key, used + 1);
    return true;
  };

  const onFriendRequested = async (event: { requesterId: number; addresseeId: number }) => {
    if (event.requesterId === event.addresseeId) return 0;
    const name = await sources.findActiveUserDisplayName(event.requesterId);
    if (!name) return 0;
    if (!takeFriendRequestSlot(event.requesterId)) {
      logger.warn(`[NOTIFICATIONS] friend_request: tope diario del usuario ${event.requesterId}`);
      return 0;
    }
    return run([
      buildFriendRequestRequest({ ...event, requesterName: name, now: now() }),
    ]);
  };

  const onFriendAccepted = async (event: { requesterId: number; addresseeId: number }) => {
    if (event.requesterId === event.addresseeId) return 0;
    const name = await sources.findActiveUserDisplayName(event.addresseeId);
    if (!name) return 0;
    return run([
      buildFriendAcceptedRequest({ ...event, addresseeName: name, now: now() }),
    ]);
  };

  const onForumReply = async (input: ForumReplyInput) => {
    const recipient = await sources.findAppUserIdByForumIdentity({
      email: input.recipientEmail,
      username: input.recipientUsername,
    });
    if (recipient == null) return 0;
    const sameEmail =
      input.authorEmail &&
      input.recipientEmail &&
      input.authorEmail.trim().toLowerCase() === input.recipientEmail.trim().toLowerCase();
    const sameName =
      input.authorName &&
      input.recipientUsername &&
      input.authorName.trim().toLowerCase() === input.recipientUsername.trim().toLowerCase();
    if (sameEmail || sameName) return 0;
    return run([buildForumReplyRequest(input, recipient)]);
  };

  const scanRaffleClosing = async () => {
    const current = now();
    const until = new Date(current.getTime() + CLOSING_WINDOW_MS);
    const raffles = await sources.listPublishedRafflesClosingBetween(current, until);
    let sent = 0;
    for (const raffle of raffles) {
      if (!shouldSendClosingReminder(raffle, current.getTime())) continue;
      const participants = await sources.listRaffleParticipantIds(raffle.id);
      sent += await run([buildRaffleClosingRequest(raffle, participants)]);
    }
    return sent;
  };

  const scanEventReminders = async () => {
    const current = now();
    if (hourInArgentina(current) < reminderHour) return 0;
    const events = await sources.listVisibleEventsStartingOn(tomorrowInArgentina(current));
    return run(events.map(buildEventReminderRequest));
  };

  return {
    onRafflePublished,
    onRaffleDrawn,
    onMerchantActivated,
    onForumReply,
    onFriendRequested,
    onFriendAccepted,
    scanRaffleClosing,
    scanEventReminders,

    async handleDomainEvent(event: DomainEvent) {
      switch (event.type) {
        case "raffle.published":
          return onRafflePublished(event.raffleId);
        case "raffle.drawn":
          return onRaffleDrawn(event);
        case "merchant.activated":
          return onMerchantActivated(String(event.merchantId));
        case "friend.requested":
          return onFriendRequested(event);
        case "friend.accepted":
          return onFriendAccepted(event);
        default:
          return 0;
      }
    },

    /** Job periódico: avisos de cierre de sorteos y recordatorios de eventos. */
    async runScheduledScans() {
      const result = { raffleClosing: 0, eventReminders: 0 };
      try {
        result.raffleClosing = await scanRaffleClosing();
      } catch (error) {
        logger.error("[NOTIFICATIONS JOB] raffle_closing falló:", error);
      }
      try {
        result.eventReminders = await scanEventReminders();
      } catch (error) {
        logger.error("[NOTIFICATIONS JOB] event_reminder falló:", error);
      }
      return result;
    },
  };
};

export type INotificationTriggers = ReturnType<typeof NotificationTriggers>;
