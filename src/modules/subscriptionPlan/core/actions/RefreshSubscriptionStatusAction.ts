import { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { ISubscriptionPlanRepository } from "../repository/ISubscriptionPlanRepository.js";
import { pickMercadoPagoPlanForSync } from "../domain/subscriptionPlanHelpers.js";
import { ISyncSubscriptionByPreapprovalIdAction } from "./SyncSubscriptionByPreapprovalIdAction.js";

export interface IRefreshSubscriptionStatusAction {
  execute: (params: {
    userId: string;
    preapproval_id?: string;
  }) => Promise<{
    success: boolean;
    subscription_status?: string;
    user_is_pro?: boolean;
    message?: string;
  }>;
}

const planBelongsToUser = (
  plan: { userId?: number | string | null },
  userId: string
): boolean => {
  if (plan.userId == null) return false;
  return String(plan.userId) === String(userId);
};

export const RefreshSubscriptionStatusAction = (
  userRepository: IUserRepository,
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  syncSubscriptionByPreapprovalId: ISyncSubscriptionByPreapprovalIdAction
): IRefreshSubscriptionStatusAction => {
  return {
    execute: async ({ userId, preapproval_id }) => {
      if (preapproval_id?.trim()) {
        const preapprovalId = preapproval_id.trim();
        const subscription = await subscriptionPlanRepository.getOne({
          mpPreapprovalId: preapprovalId,
        });
        // Solo las suscripciones propias. Una sin dueño o inexistente da la misma respuesta que
        // una ajena: el refresh no sirve para consultar el estado de suscripciones de otros
        // (para reclamar una suscripción sin dueño está link-subscription, que pide prueba).
        const subJson = subscription
          ? (subscription as any).toJSON?.() ?? subscription
          : null;
        if (!subJson || !planBelongsToUser(subJson, userId)) {
          return {
            success: false,
            message: "No autorizado para sincronizar esa suscripción",
          };
        }
        return syncSubscriptionByPreapprovalId.execute(preapprovalId);
      }

      const result = await subscriptionPlanRepository.get({
        userId,
        page_count: 100,
        page_number: 0,
      });
      const plans = (result?.subscriptionPlans ?? []).map((p: any) =>
        p?.toJSON?.() ?? p
      );
      const planForSync = pickMercadoPagoPlanForSync(plans);

      if (!planForSync?.mpPreapprovalId) {
        return {
          success: false,
          message: "No subscription found for user",
        };
      }

      return syncSubscriptionByPreapprovalId.execute(
        String(planForSync.mpPreapprovalId)
      );
    },
  };
};
