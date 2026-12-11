import { DependencyManager } from "../../../../dependencyManager.js";
import { getUserActions } from "../../core/actions/actionsProvider.js";
import { IUserRepository } from "../../core/repository/IMongoUserRepository.js";
import { IHashService } from "../../core/services/IHashService.js";
import { UserControllers } from "./UserControllers.js";
import { IMerchantRepository } from "../../../merchants/core/repository/IMerchantRepository.js";
import { IPushNotificationRepository } from "../../../pushNotifications/core/repository/IPushNotificationRepository.js";
import { ISubscriptionPlanRepository } from "../../../subscriptionPlan/core/repository/ISubscriptionPlanRepository.js";
import { IRefreshTokenRepository } from "../../core/repository/IRefreshTokenRepository.js";
import { IPaymentRepository } from "../../../payment/core/repository/IPaymentRepository.js";
import { MercadoPagoSyncService } from "../../../../services/mercadopagoService/core/service/mercadoPagoSyncService.js";
import { MercadoPagoGateway } from "../../../../services/mercadopagoService/core/gateway/mercadoPagoGateway.js";
import { IInternalMemberRepository } from "../../../internalMembers/core/repository/IInternalMemberRepository.js";
import { IFileStorageService } from "../../../merchants/infrastructure/services/FileStorageService.js";
import type { IReferralActions } from "../../../referrals/core/actions/referralActions.js";

export const getUserControllers = (dependencyManager: DependencyManager) => {
  const UserRepository = getUserRepository(dependencyManager);
  const hashService = getHashService(dependencyManager);
  const refreshTokenRepository = getRefreshTokenRepository(dependencyManager);
  const merchantsRepository = getMerchantsRepository(dependencyManager);
  const notificationsRepository = getNotificationsRepository(dependencyManager);
  const subscriptionPlanRepository = getSubscriptionPlanRepository(dependencyManager);
  const paymentRepository = getPaymentRepository(dependencyManager);
  const mercadoPagoSyncService = dependencyManager.resolve(
    "mercadoPagoSyncService"
  ) as MercadoPagoSyncService;
  const internalMemberRepository = dependencyManager.resolve(
    "internalMemberRepository"
  ) as IInternalMemberRepository;
  const fileStorageService = dependencyManager.resolve(
    "fileStorageService"
  ) as IFileStorageService;
  const mercadoPagoGateway = dependencyManager.resolve(
    "mercadoPagoGateway"
  ) as MercadoPagoGateway;
  const UserActions = getUserActions(
    UserRepository,
    hashService,
    refreshTokenRepository,
    merchantsRepository,
    notificationsRepository,
    subscriptionPlanRepository,
    paymentRepository,
    mercadoPagoSyncService,
    internalMemberRepository,
    fileStorageService,
    mercadoPagoGateway,
    buildOnUserCreated(dependencyManager)
  );
  return UserControllers(UserActions);
};

/** Alta con código de invitación: registra el referido y acredita las chances extra. */
const buildOnUserCreated = (dependencyManager: DependencyManager) => {
  const referralActions = dependencyManager.resolve(
    "referralActions"
  ) as IReferralActions;
  return async (user: any, body: any) => {
    const code = body?.referralCode;
    const userId = Number(user?.id);
    if (!code || !Number.isFinite(userId)) return;
    const result = await referralActions.registerReferral(
      userId,
      code,
      body?.referralChannel
    );
    if (!result.ok) {
      console.info(`[referrals] alta ${userId} sin referido: ${result.reason}`);
    }
  };
};

const getRefreshTokenRepository = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve(
    "refreshTokenRepository"
  ) as IRefreshTokenRepository;
};

const getUserRepository = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve("userRepository") as IUserRepository;
};
const getHashService = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve("hashService") as IHashService;
};

const getMerchantsRepository = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve(
    "merchantRepository"
  ) as IMerchantRepository;
};
const getNotificationsRepository = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve(
    "pushNotificationRepository"
  ) as IPushNotificationRepository;
};
const getSubscriptionPlanRepository = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve(
    "subscriptionPlanRepository"
  ) as ISubscriptionPlanRepository;
};
const getPaymentRepository = (dependencyManager: DependencyManager) => {
  return dependencyManager.resolve(
    "paymentRepository"
  ) as IPaymentRepository;
};
