import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";

export const NOTIFICATION_TYPES = [
  "raffle_new",
  "raffle_closing",
  "raffle_result",
  "benefit_new",
  "event_reminder",
  "forum_reply",
  /** Recordatorio de checkout de PRO sin terminar (jobs/proCheckoutReminder.cron.ts). */
  "pro_checkout_reminder",
  /** PM nuevo del foro (enviado desde la app o desde la web): jobs/privateMessages.cron.ts. */
  "private_message",
  /** Cumpleaños de amigos (jobs/friendBirthdays.cron.ts). */
  "friend_birthday",
  /** Feed social (src/modules/feed/core/feedNotifier.ts): comentario, respuesta, compartido y mención. */
  "feed_comment",
  "feed_reply",
  "feed_share",
  "feed_mention",
  /** Amistades (src/modules/connections → eventos friend.requested / friend.accepted). */
  "friend_request",
  "friend_accepted",
  "generic",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const isNotificationType = (value: unknown): value is NotificationType =>
  typeof value === "string" &&
  (NOTIFICATION_TYPES as readonly string[]).includes(value);

/** Categorías que el usuario puede apagar desde la app. */
export const PREFERENCE_KEYS = ["raffles", "benefits", "events", "forum"] as const;
export type PreferenceKey = (typeof PREFERENCE_KEYS)[number];
export type NotificationPreferences = Record<PreferenceKey, boolean>;

export const DEFAULT_PREFERENCES: NotificationPreferences = {
  raffles: true,
  benefits: true,
  events: true,
  forum: true,
};

/** generic no pertenece a ninguna categoría: siempre se entrega. */
export const preferenceKeyForType = (
  type: NotificationType,
): PreferenceKey | null => {
  switch (type) {
    case "raffle_new":
    case "raffle_closing":
    case "raffle_result":
      return "raffles";
    case "benefit_new":
    // Aviso comercial (PRO): quien apagó "beneficios" no lo recibe.
    case "pro_checkout_reminder":
      return "benefits";
    case "event_reminder":
    // Los cumpleaños están en el calendario: quien apagó "eventos" no recibe este aviso.
    case "friend_birthday":
      return "events";
    case "forum_reply":
    // Son mensajes privados del foro: los apaga la categoría "foro".
    case "private_message":
    // Actividad de la comunidad en el feed: la apaga la misma categoría.
    case "feed_comment":
    case "feed_reply":
    case "feed_share":
    case "feed_mention":
    // Solicitudes de amistad: también son actividad de la comunidad.
    case "friend_request":
    case "friend_accepted":
      return "forum";
    default:
      return null;
  }
};

/** Completa las preferencias guardadas (o ausentes) con los valores por defecto. */
export const resolvePreferences = (
  stored?: Partial<NotificationPreferences> | null,
): NotificationPreferences => {
  const result = { ...DEFAULT_PREFERENCES };
  if (!stored) return result;
  for (const key of PREFERENCE_KEYS) {
    if (typeof stored[key] === "boolean") result[key] = stored[key] as boolean;
  }
  return result;
};

export const isAllowedByPreferences = (
  type: NotificationType,
  stored?: Partial<NotificationPreferences> | null,
): boolean => {
  const key = preferenceKeyForType(type);
  if (!key) return true;
  return resolvePreferences(stored)[key];
};

/**
 * Valida el body de PUT /users/me/notification-preferences. Acepta un subconjunto de
 * claves (las que faltan conservan el valor actual); rechaza claves desconocidas o no booleanas.
 */
export const parsePreferencesInput = (
  body: unknown,
): Partial<NotificationPreferences> => {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new CodedError(
      ERROR_CODES.NTF_INVALID_PREFERENCES,
      "Las preferencias deben ser un objeto { raffles, benefits, events, forum }.",
      400,
    );
  }
  const input = body as Record<string, unknown>;
  const result: Partial<NotificationPreferences> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!(PREFERENCE_KEYS as readonly string[]).includes(key)) {
      throw new CodedError(
        ERROR_CODES.NTF_INVALID_PREFERENCES,
        `Preferencia desconocida: ${key}.`,
        400,
      );
    }
    if (typeof value !== "boolean") {
      throw new CodedError(
        ERROR_CODES.NTF_INVALID_PREFERENCES,
        `La preferencia ${key} debe ser true o false.`,
        400,
      );
    }
    result[key as PreferenceKey] = value;
  }
  return result;
};
