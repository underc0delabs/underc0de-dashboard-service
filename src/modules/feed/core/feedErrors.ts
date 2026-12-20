import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";

/** Errores del feed: siempre con código UC-FEED-xxx (ver helpers/errorCodes.ts). */
export class FeedError extends CodedError {
  constructor(code: string, message: string, status: number, public readonly extra?: Record<string, unknown>) {
    super(code, message, status, "FeedError");
  }
}

export const feedInvalid = (message: string) => new FeedError(ERROR_CODES.FEED_INVALID_INPUT, message, 400);

/** 404 genérico: no revela si existe, si está oculto o si es de otro. */
export const feedNotFound = () => new FeedError(ERROR_CODES.FEED_NOT_FOUND, "No encontrado", 404);

export const feedInvalidId = () => new FeedError(ERROR_CODES.FEED_INVALID_ID, "Id inválido", 400);

export const feedNotLinked = () =>
  new FeedError(ERROR_CODES.FEED_NOT_LINKED, "Vinculá tu cuenta del foro para participar", 403);

export const feedBanned = (until: Date | null) =>
  new FeedError(
    ERROR_CODES.FEED_BANNED,
    until ? "Estás suspendido del feed hasta la fecha indicada" : "Estás suspendido del feed",
    403,
    { until: until ? until.toISOString() : null },
  );

export const feedNotModerator = () =>
  new FeedError(ERROR_CODES.FEED_NOT_MODERATOR, "Solo los moderadores del feed pueden hacer esto", 403);
