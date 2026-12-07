import {
  FORUM_STATUS,
  MERCADOPAGO_STATUS,
  SUBSCRIPTION_STATUS,
} from "../domain/memberIntegrationStatuses.js";
import { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { UserNotExistException } from "../../../users/core/exceptions/UserNotExistException.js";
import { IInternalMemberRepository } from "../repository/IInternalMemberRepository.js";
import { ISubscriptionPlanRepository } from "../../../subscriptionPlan/core/repository/ISubscriptionPlanRepository.js";

export interface IGetMemberBundleByAppUserIdAction {
  execute: (
    appUserId: string
  ) => Promise<{
    user: unknown;
    internalMember: unknown;
    subscriptionPlans: unknown[];
    subscriptionPagination: unknown;
  }>;
}

export const GetMemberBundleByAppUserIdAction = (
  userRepository: IUserRepository,
  internalMemberRepository: IInternalMemberRepository,
  subscriptionPlanRepository: ISubscriptionPlanRepository
): IGetMemberBundleByAppUserIdAction => ({
  async execute(appUserId) {
    const user = await userRepository.getById(appUserId);
    if (!user) {
      throw new UserNotExistException();
    }
    // Solo lectura: si todavía no existe el registro se devuelve uno vacío sin guardarlo.
    // Los PATCH/POST de foro, Mercado Pago y suscripción lo crean cuando hace falta.
    const member: any =
      (await internalMemberRepository.findByAppUserId(Number(appUserId))) ?? {
        id: null,
        appUserId: Number(appUserId),
        forumStatus: FORUM_STATUS.NOT_LINKED,
        mercadopagoStatus: MERCADOPAGO_STATUS.NOT_CONFIGURED,
        subscriptionStatus: SUBSCRIPTION_STATUS.NONE,
      };

    const subsResult = await subscriptionPlanRepository.get({
      userId: Number(appUserId),
      page_count: 100,
      page_number: 0,
    });
    const raw = subsResult?.subscriptionPlans ?? [];
    const subscriptionPlans = raw.map((row: any) =>
      row?.toJSON ? row.toJSON() : row
    );

    return {
      user,
      internalMember: member,
      subscriptionPlans,
      subscriptionPagination: subsResult?.pagination ?? null,
    };
  },
});
