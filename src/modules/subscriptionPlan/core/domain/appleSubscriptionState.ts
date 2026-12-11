import type {
  AppleRenewalInfoPayload,
  AppleTransactionPayload,
} from "../../../../services/appleIap/verifyAppleJws.js";

export type AppleRowStatus = "ACTIVE" | "EXPIRED" | "CANCELLED" | "PAYMENT_FAILED";

export interface AppleRowState {
  status: AppleRowStatus;
  /** Hasta cuándo da PRO (vencimiento del período o fin de la gracia). */
  expirationDate: Date | null;
}

/** Margen antes de que el job marque EXPIRED una fila ACTIVE vencida (renovaciones demoradas). */
export const APPLE_EXPIRY_GRACE_DAYS = 3;

const positive = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

/**
 * Estado de una suscripción a partir de la transacción firmada y, si la hay, de la info de
 * renovación. Revocada → CANCELLED. Si el período terminó pero Apple informa un período de
 * gracia futuro, sigue ACTIVE hasta el fin de la gracia.
 */
export const resolveAppleRowState = (
  tx: AppleTransactionPayload,
  renewal: AppleRenewalInfoPayload | null | undefined,
  now: number,
): AppleRowState => {
  const expires = positive(tx.expiresDate);
  if (positive(tx.revocationDate) != null) {
    return { status: "CANCELLED", expirationDate: expires != null ? new Date(expires) : null };
  }
  const grace = positive(renewal?.gracePeriodExpiresDate);
  if (expires == null) {
    return { status: "ACTIVE", expirationDate: null };
  }
  if (expires > now) {
    return { status: "ACTIVE", expirationDate: new Date(expires) };
  }
  if (grace != null && grace > now) {
    return { status: "ACTIVE", expirationDate: new Date(grace) };
  }
  return { status: "EXPIRED", expirationDate: new Date(expires) };
};

/** Tipos de notificación V2 que cambian el estado de la fila. */
export const HANDLED_APPLE_NOTIFICATION_TYPES = new Set([
  "SUBSCRIBED",
  "DID_RENEW",
  "DID_CHANGE_RENEWAL_STATUS",
  "DID_FAIL_TO_RENEW",
  "EXPIRED",
  "GRACE_PERIOD_EXPIRED",
  "REFUND",
  "REVOKE",
  "REFUND_REVERSED",
  "RENEWAL_EXTENDED",
  "OFFER_REDEEMED",
]);

export type AppleNotificationDecision =
  | { action: "update"; state: AppleRowState }
  | { action: "ignore" };

/**
 * Qué hacer con la fila ante una notificación ya verificada.
 * - EXPIRED / GRACE_PERIOD_EXPIRED: vence.
 * - REFUND / REVOKE: se revoca (CANCELLED).
 * - DID_FAIL_TO_RENEW: con gracia futura sigue PRO; sin gracia, PAYMENT_FAILED (sin PRO).
 * - El resto (SUBSCRIBED, DID_RENEW, cambio de autorrenovación, extensiones…): según la
 *   transacción firmada, con la misma regla que verify.
 */
export const decideAppleNotification = (
  notificationType: string,
  tx: AppleTransactionPayload,
  renewal: AppleRenewalInfoPayload | null | undefined,
  now: number,
): AppleNotificationDecision => {
  if (!HANDLED_APPLE_NOTIFICATION_TYPES.has(notificationType)) {
    return { action: "ignore" };
  }
  const expires = positive(tx.expiresDate);
  const expiresAt = expires != null ? new Date(expires) : null;

  switch (notificationType) {
    case "EXPIRED":
    case "GRACE_PERIOD_EXPIRED":
      return { action: "update", state: { status: "EXPIRED", expirationDate: expiresAt } };
    case "REFUND":
    case "REVOKE":
      return { action: "update", state: { status: "CANCELLED", expirationDate: expiresAt } };
    case "DID_FAIL_TO_RENEW": {
      const state = resolveAppleRowState(tx, renewal, now);
      if (state.status === "EXPIRED") {
        return { action: "update", state: { status: "PAYMENT_FAILED", expirationDate: expiresAt } };
      }
      return { action: "update", state };
    }
    default:
      return { action: "update", state: resolveAppleRowState(tx, renewal, now) };
  }
};
