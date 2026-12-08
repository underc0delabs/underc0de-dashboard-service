import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";

/**
 * A quién se envía. Las audiencias del panel son all | pro | free | { userIds }.
 * Los disparadores automáticos pueden además filtrar por país/provincia (sorteos con
 * ubicación) y excluir usuarios (p. ej. quien ya participa).
 */
export type Audience = {
  kind: "all" | "pro" | "free" | "users";
  userIds?: number[];
  country?: string | null;
  province?: string | null;
  excludeUserIds?: number[];
};

export const MAX_EXPLICIT_USER_IDS = 5000;

const toPositiveInt = (value: unknown): number | null => {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
};

const invalid = (message: string) =>
  new CodedError(ERROR_CODES.NTF_INVALID_AUDIENCE, message, 400);

/** Valida la audiencia del body de POST /admin/notifications/send. */
export const parseAudience = (input: unknown): Audience => {
  if (input === "all" || input === "pro" || input === "free") {
    return { kind: input };
  }
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const raw = (input as { userIds?: unknown }).userIds;
    if (!Array.isArray(raw) || raw.length === 0) {
      throw invalid("audience.userIds debe ser una lista de ids de usuario.");
    }
    if (raw.length > MAX_EXPLICIT_USER_IDS) {
      throw invalid(`audience.userIds admite hasta ${MAX_EXPLICIT_USER_IDS} ids.`);
    }
    const ids: number[] = [];
    for (const value of raw) {
      const id = toPositiveInt(value);
      if (id == null) throw invalid(`Id de usuario inválido en audience.userIds: ${String(value)}.`);
      ids.push(id);
    }
    return { kind: "users", userIds: Array.from(new Set(ids)) };
  }
  throw invalid("audience debe ser 'all', 'pro', 'free' o { userIds: number[] }.");
};

/** Valor guardado en PushNotifications.audience. */
export const audienceLabel = (audience: Audience): string => audience.kind;

/** Audiencias del panel viejo (todos / usersPro / normalUsers / usuarioEspecifico). */
export const audienceFromLegacy = (
  audience: unknown,
  userId?: unknown,
): Audience => {
  const id = toPositiveInt(userId);
  if (id != null) return { kind: "users", userIds: [id] };
  switch (audience) {
    case "todos":
      return { kind: "all" };
    case "usersPro":
      return { kind: "pro" };
    case "normalUsers":
      return { kind: "free" };
    default:
      return parseAudience(audience);
  }
};
