export interface AppleNotificationClaim {
  notificationUUID: string;
  notificationType: string;
  subtype: string | null;
  originalTransactionId: string | null;
  environment: string | null;
  /** signedDate de la notificación (ms epoch). */
  signedDate: number;
}

export type AppleNotificationOutcome =
  | "applied"
  | "stale"
  | "no_owner"
  | "ignored"
  | "test";

/**
 * Registro de notificaciones de App Store Server Notifications ya procesadas
 * (idempotencia ante reintentos de Apple y orden entre notificaciones).
 */
export interface IAppleNotificationStore {
  /**
   * Reserva el notificationUUID. "duplicate" si ya se procesó o lo está procesando otro
   * request (una reserva colgada de más de unos minutos se puede retomar).
   */
  claim: (claim: AppleNotificationClaim) => Promise<"claimed" | "duplicate">;
  /** Marca el resultado de una notificación reservada. */
  finish: (notificationUUID: string, outcome: AppleNotificationOutcome) => Promise<void>;
  /** Libera la reserva para que el reintento de Apple la vuelva a procesar. */
  release: (notificationUUID: string) => Promise<void>;
  /** signedDate (ms) de la última notificación aplicada a esa suscripción, o null. */
  latestAppliedSignedDate: (originalTransactionId: string) => Promise<number | null>;
}
