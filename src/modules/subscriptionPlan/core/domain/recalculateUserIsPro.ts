import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { resolveIsProAfterMpSync } from "../../../users/core/domain/userVipPolicy.js";

/**
 * Recalcula y guarda is_pro del usuario sobre TODAS sus suscripciones (Apple, Mercado Pago y
 * grants internos), con la misma regla que el sync de Mercado Pago. `currentGivesPro` es el
 * estado recién decidido para la fila `currentPreapprovalId` (su copia en la base se ignora).
 * Así una Apple vencida no le saca el PRO a quien paga por Mercado Pago, ni al revés.
 */
export const recalculateUserIsPro = async (
  userRepository: IUserRepository,
  userId: string,
  currentGivesPro: boolean,
  currentPreapprovalId: string | null | undefined,
): Promise<boolean> => {
  const user = await userRepository.getById(userId);
  const plans = (user as any)?.subscriptionPlans ?? (user as any)?.dataValues?.subscriptionPlans ?? [];
  const isPro = resolveIsProAfterMpSync(currentGivesPro, plans, currentPreapprovalId ?? null);
  await userRepository.edit({ is_pro: isPro } as any, userId);
  return isPro;
};
