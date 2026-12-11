import { IUserRepository } from '../../../users/core/repository/IMongoUserRepository.js';
import { ISubscriptionPlanRepository } from '../repository/ISubscriptionPlanRepository.js';
import {
  AppleIapError,
  getExpectedAppleBundleId,
  getExpectedAppleProductId,
  normalizeAppleEnvironment,
  verifyAppleSignedTransaction,
  VerifyAppleJwsOptions,
} from '../../../../services/appleIap/verifyAppleJws.js';
import { AppleRowState, resolveAppleRowState } from '../domain/appleSubscriptionState.js';
import { recalculateUserIsPro } from '../domain/recalculateUserIsPro.js';

export interface AppleSubscriptionVerifyInput {
  userId: string;
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  signedTransactionInfo: string;
  environment?: string | null;
}

export interface AppleSubscriptionVerifyResult {
  success: boolean;
  user_is_pro?: boolean;
  subscription_status?: string;
  message?: string;
}

export const applePreapprovalId = (originalTransactionId: string): string =>
  `apple-${originalTransactionId}`;

const rowField = (row: any, key: string): any => row?.[key] ?? row?.dataValues?.[key];

/**
 * Estado a guardar cuando el usuario manda una transacción firmada. Dos protecciones ante
 * reenvíos de un JWS viejo (sigue firmado por Apple aunque la compra cambió después):
 * - una fila revocada (REFUND/REVOKE) no vuelve a ACTIVE con la MISMA transacción;
 * - una fila ACTIVE con vencimiento futuro (p. ej. en período de gracia, informado por una
 *   notificación) no se baja con una transacción ya vencida.
 */
export const resolveVerifyState = (
  fromTransaction: AppleRowState,
  transactionId: string,
  existing: any | null,
  now: number,
): AppleRowState => {
  if (!existing) return fromTransaction;
  const existingStatus = rowField(existing, 'status');
  const existingTx = rowField(existing, 'transactionId');
  const existingExp = rowField(existing, 'expirationDate');
  const existingExpMs = existingExp ? new Date(existingExp).getTime() : null;

  if (
    existingStatus === 'CANCELLED' &&
    fromTransaction.status === 'ACTIVE' &&
    existingTx != null &&
    String(existingTx) === transactionId
  ) {
    return {
      status: 'CANCELLED',
      expirationDate: existingExpMs != null ? new Date(existingExpMs) : fromTransaction.expirationDate,
    };
  }
  if (
    fromTransaction.status === 'EXPIRED' &&
    existingStatus === 'ACTIVE' &&
    existingExpMs != null &&
    existingExpMs > now
  ) {
    return { status: 'ACTIVE', expirationDate: new Date(existingExpMs) };
  }
  return fromTransaction;
};

export interface IVerifyAppleSubscriptionAction {
  execute: (
    input: AppleSubscriptionVerifyInput,
  ) => Promise<AppleSubscriptionVerifyResult>;
}

export const VerifyAppleSubscriptionAction = (
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  userRepository: IUserRepository,
  options: { verifyOptions?: VerifyAppleJwsOptions; now?: () => number } = {},
): IVerifyAppleSubscriptionAction => ({
  execute: async (input) => {
    const user = await userRepository.getById(input.userId);
    if (!user) {
      throw new Error('Usuario no encontrado');
    }

    const payload = await verifyAppleSignedTransaction(
      input.signedTransactionInfo,
      options.verifyOptions,
    );
    // Solo el environment firmado por Apple; el que manda la app es informativo.
    const environment = normalizeAppleEnvironment(payload.environment);

    if (payload.bundleId !== getExpectedAppleBundleId()) {
      throw new AppleIapError('bundle_mismatch', 'La transacción no corresponde a esta app', environment);
    }
    if (payload.productId !== getExpectedAppleProductId()) {
      throw new AppleIapError('product_mismatch', 'Producto de suscripción inválido', environment);
    }

    // Los ids salen del JWS verificado: los del body no se usan para decidir nada.
    const originalTransactionId = payload.originalTransactionId?.trim();
    const transactionId = payload.transactionId?.trim();
    const productId = payload.productId.trim();

    if (!originalTransactionId || !transactionId || !environment) {
      throw new AppleIapError('incomplete', 'Datos de transacción incompletos', environment);
    }

    const existingByOriginal = await subscriptionPlanRepository.getOne({
      originalTransactionId,
    });
    if (existingByOriginal) {
      const existingUserId = rowField(existingByOriginal, 'userId');
      if (
        existingUserId != null &&
        String(existingUserId) !== String(input.userId)
      ) {
        throw new AppleIapError(
          'other_account',
          'Esta suscripción ya está asociada a otra cuenta',
          environment,
        );
      }
    }

    const nowMs = (options.now ?? Date.now)();
    const { status, expirationDate } = resolveVerifyState(
      resolveAppleRowState(payload, null, nowMs),
      transactionId,
      existingByOriginal,
      nowMs,
    );
    const mpPreapprovalId = applePreapprovalId(originalTransactionId);
    const now = new Date(nowMs);
    const fields = {
      userId: (user as any).id,
      status,
      provider: 'apple',
      productId,
      transactionId,
      originalTransactionId,
      mpPreapprovalId,
      nextPaymentDate: expirationDate,
      expirationDate,
      environment,
      lastValidatedAt: now,
    };

    if (rowField(existingByOriginal, 'id') != null) {
      await subscriptionPlanRepository.edit(
        fields as any,
        String(rowField(existingByOriginal, 'id')),
      );
    } else {
      await subscriptionPlanRepository.save({ ...fields, startedAt: now } as any);
    }

    // is_pro sobre todas las suscripciones: una Apple vencida no baja un Mercado Pago activo.
    const isPro = await recalculateUserIsPro(
      userRepository,
      input.userId,
      status === 'ACTIVE',
      mpPreapprovalId,
    );

    return {
      success: true,
      user_is_pro: isPro,
      subscription_status: status,
      message: status === 'ACTIVE' ? 'Suscripción activada' : 'Suscripción no activa',
    };
  },
});
