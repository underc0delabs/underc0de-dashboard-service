import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import type { ISubscriptionPlanRepository } from "../repository/ISubscriptionPlanRepository.js";
import type {
  AppleNotificationOutcome,
  IAppleNotificationStore,
} from "../repository/IAppleNotificationStore.js";
import {
  AppleIapError,
  AppleNotificationPayload,
  AppleRenewalInfoPayload,
  AppleTransactionPayload,
  getExpectedAppleBundleId,
  getExpectedAppleProductId,
  MAX_APPLE_JWS_LENGTH,
  normalizeAppleEnvironment,
  verifyAppleJws,
  VerifyAppleJwsOptions,
} from "../../../../services/appleIap/verifyAppleJws.js";
import { decideAppleNotification } from "../domain/appleSubscriptionState.js";
import { recalculateUserIsPro } from "../domain/recalculateUserIsPro.js";

export interface AppleNotificationResult {
  /** 200: procesada o descartada a propósito; 400: payload inválido; 500: reintentar. */
  httpStatus: 200 | 400 | 500;
  outcome: AppleNotificationOutcome | "duplicate" | "rejected" | "error";
  reason?: string;
}

export interface IHandleAppleNotificationAction {
  execute: (signedPayload: unknown) => Promise<AppleNotificationResult>;
}

export interface HandleAppleNotificationDeps {
  subscriptionPlanRepository: ISubscriptionPlanRepository;
  userRepository: IUserRepository;
  store: IAppleNotificationStore;
  /** Solo para tests: root de confianza y reloj. */
  verifyOptions?: VerifyAppleJwsOptions;
  now?: () => number;
  log?: Pick<Console, "info" | "warn" | "error">;
}

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const TX_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const TYPE_RE = /^[A-Z_]{1,64}$/;

const reject = (reason: string): AppleNotificationResult => ({
  httpStatus: 400,
  outcome: "rejected",
  reason,
});

const rowUserId = (row: any): number | string | null =>
  row?.userId ?? row?.dataValues?.userId ?? null;

const rowField = (row: any, key: string): any => row?.[key] ?? row?.dataValues?.[key];

/**
 * App Store Server Notifications V2. Endpoint público: solo actúa sobre payloads firmados por
 * Apple (cadena contra el root fijado), de nuestro bundle y producto, y solo sobre filas que ya
 * tienen dueño (las crea verify con el JWT del usuario). Nunca crea filas ni asigna dueños.
 */
export const HandleAppleNotificationAction = (
  deps: HandleAppleNotificationDeps,
): IHandleAppleNotificationAction => {
  const log = deps.log ?? console;
  const clock = deps.now ?? Date.now;

  return {
    execute: async (signedPayload) => {
      if (typeof signedPayload !== "string" || !signedPayload || signedPayload.length > MAX_APPLE_JWS_LENGTH) {
        log.warn("[APPLE NOTIF] rechazada", { reason: "bad_jws" });
        return reject("bad_jws");
      }

      // 1. Firma y contenido.
      let payload: AppleNotificationPayload;
      let tx: AppleTransactionPayload | null = null;
      let renewal: AppleRenewalInfoPayload | null = null;
      let environment: "Production" | "Sandbox" | null;
      try {
        payload = await verifyAppleJws<AppleNotificationPayload>(signedPayload, deps.verifyOptions);
        const data = payload.data;
        environment = normalizeAppleEnvironment(data?.environment);

        if (
          typeof payload.notificationType !== "string" ||
          !TYPE_RE.test(payload.notificationType) ||
          typeof payload.notificationUUID !== "string" ||
          !UUID_RE.test(payload.notificationUUID) ||
          typeof payload.signedDate !== "number" ||
          !Number.isFinite(payload.signedDate)
        ) {
          throw new AppleIapError("incomplete", "Notificación incompleta");
        }
        if (payload.subtype != null && (typeof payload.subtype !== "string" || !TYPE_RE.test(payload.subtype))) {
          throw new AppleIapError("incomplete", "Notificación incompleta");
        }
        // Apple firma con la misma cadena las notificaciones de TODAS las apps: sin nuestro
        // bundle no se registra nada. Las de resumen (RENEWAL_EXTENSION masivo) traen
        // `summary` en vez de `data`.
        if (!data) {
          const summaryBundle = (payload.summary as any)?.bundleId;
          if (summaryBundle !== getExpectedAppleBundleId()) {
            throw new AppleIapError("bundle_mismatch", "Bundle ajeno");
          }
          environment = normalizeAppleEnvironment((payload.summary as any)?.environment);
        } else {
          if (data.bundleId !== getExpectedAppleBundleId()) {
            throw new AppleIapError("bundle_mismatch", "Bundle ajeno", environment);
          }
          if (!environment) {
            throw new AppleIapError("environment_mismatch", "Environment inválido");
          }
          if (data.signedTransactionInfo != null) {
            tx = await verifyAppleJws<AppleTransactionPayload>(data.signedTransactionInfo, deps.verifyOptions);
            if (tx.bundleId !== getExpectedAppleBundleId()) {
              throw new AppleIapError("bundle_mismatch", "Bundle ajeno", environment);
            }
            if (normalizeAppleEnvironment(tx.environment) !== environment) {
              throw new AppleIapError("environment_mismatch", "Environment inconsistente", environment);
            }
            if (typeof tx.originalTransactionId !== "string" || !TX_ID_RE.test(tx.originalTransactionId)) {
              throw new AppleIapError("incomplete", "Transacción incompleta", environment);
            }
            if (tx.transactionId != null && (typeof tx.transactionId !== "string" || !TX_ID_RE.test(tx.transactionId))) {
              throw new AppleIapError("incomplete", "Transacción incompleta", environment);
            }
          }
          if (data.signedRenewalInfo != null) {
            renewal = await verifyAppleJws<AppleRenewalInfoPayload>(data.signedRenewalInfo, deps.verifyOptions);
            if (normalizeAppleEnvironment(renewal.environment) !== environment) {
              throw new AppleIapError("environment_mismatch", "Environment inconsistente", environment);
            }
            if (tx && renewal.originalTransactionId !== tx.originalTransactionId) {
              throw new AppleIapError("incomplete", "Renovación de otra suscripción", environment);
            }
          }
        }
      } catch (error) {
        const reason = error instanceof AppleIapError ? error.reason : "bad_jws";
        log.warn("[APPLE NOTIF] rechazada", {
          reason,
          environment: error instanceof AppleIapError ? error.environment ?? null : null,
        });
        return reject(reason);
      }

      const notificationType = payload.notificationType as string;
      const notificationUUID = payload.notificationUUID as string;
      const subtype = payload.subtype ?? null;
      const originalTransactionId = tx?.originalTransactionId ?? null;
      const logCtx = { notificationType, subtype, notificationUUID, environment, originalTransactionId };

      // 2. Idempotencia: Apple reintenta hasta recibir 2xx.
      let claimed: "claimed" | "duplicate";
      try {
        claimed = await deps.store.claim({
          notificationUUID,
          notificationType,
          subtype,
          originalTransactionId,
          environment,
          signedDate: payload.signedDate as number,
        });
      } catch (error: any) {
        log.error("[APPLE NOTIF] no se pudo registrar", { ...logCtx, message: error?.message });
        return { httpStatus: 500, outcome: "error" };
      }
      if (claimed === "duplicate") {
        log.info("[APPLE NOTIF] duplicada, sin cambios", logCtx);
        return { httpStatus: 200, outcome: "duplicate" };
      }

      try {
        const outcome = await applyNotification();
        await deps.store.finish(notificationUUID, outcome);
        log.info("[APPLE NOTIF] procesada", { ...logCtx, outcome });
        return { httpStatus: 200, outcome };
      } catch (error: any) {
        log.error("[APPLE NOTIF] falló el procesamiento; Apple reintentará", {
          ...logCtx,
          message: error?.message,
        });
        try {
          await deps.store.release(notificationUUID);
        } catch {
          // Si no se puede liberar, la reserva se retoma sola a los pocos minutos.
        }
        return { httpStatus: 500, outcome: "error" };
      }

      async function applyNotification(): Promise<AppleNotificationOutcome> {
        if (notificationType === "TEST") return "test";
        if (!tx || !originalTransactionId) return "ignored";

        if (tx.productId !== getExpectedAppleProductId()) {
          log.warn("[APPLE NOTIF] producto ajeno, sin cambios", { ...logCtx, reason: "product_mismatch" });
          return "ignored";
        }

        const decision = decideAppleNotification(notificationType, tx, renewal, clock());
        if (decision.action === "ignore") return "ignored";

        const row = await deps.subscriptionPlanRepository.getOne({
          originalTransactionId,
          provider: "apple",
        });
        const userId = rowUserId(row);
        if (!row || userId == null) {
          // Sin dueño no se crea nada: la fila la crea verify con el usuario autenticado.
          log.warn("[APPLE NOTIF] suscripción sin dueño en la base", logCtx);
          return "no_owner";
        }

        const rowEnvironment = normalizeAppleEnvironment(rowField(row, "environment"));
        if (rowEnvironment && rowEnvironment !== environment) {
          log.warn("[APPLE NOTIF] environment distinto al de la fila, sin cambios", {
            ...logCtx,
            reason: "environment_mismatch",
            userId: Number(userId),
          });
          return "ignored";
        }

        // Apple no garantiza el orden: una notificación más vieja que la última aplicada
        // no pisa el estado (y un reenvío viejo no puede revivir una suscripción).
        const latest = await deps.store.latestAppliedSignedDate(originalTransactionId);
        if (latest != null && latest > (payload.signedDate as number)) {
          log.info("[APPLE NOTIF] más vieja que la última aplicada, sin cambios", logCtx);
          return "stale";
        }

        const { status, expirationDate } = decision.state;
        await deps.subscriptionPlanRepository.edit(
          {
            status,
            expirationDate,
            nextPaymentDate: expirationDate,
            ...(tx.transactionId ? { transactionId: tx.transactionId } : {}),
            environment,
            lastValidatedAt: new Date(clock()),
          } as any,
          String(rowField(row, "id")),
        );

        const isPro = await recalculateUserIsPro(
          deps.userRepository,
          String(userId),
          status === "ACTIVE",
          rowField(row, "mpPreapprovalId"),
        );
        log.info("[APPLE NOTIF] estado actualizado", {
          ...logCtx,
          userId: Number(userId),
          status,
          isPro,
        });
        return "applied";
      }
    },
  };
};
