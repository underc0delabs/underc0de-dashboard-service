import { IUserRepository } from "../repository/IMongoUserRepository.js";
import { IHashService } from "../services/IHashService.js";
import { EditUserAction, IEditUserAction } from "./EditUserAction.js";
import { GetAllUsersAction, IGetAllUsersAction } from "./GetAllUsersAction.js";
import {
  GetUsersBirthdaysAction,
  IGetUsersBirthdaysAction,
} from "./GetUsersBirthdaysAction.js";
import { GetOneUserAction, IGetOneUserAction } from "./GetOneUserAction.js";
import { GetUserByIdAction, IGetUserByIdAction } from "./GetUserByIdAction.js";
import { ILoginUserAction, LoginUserAction } from "./LoginUserAction.js";
import { IRemoveUserAction, RemoveUserAction } from "./RemoveUserAction.js";
import { ISaveUserAction, OnUserCreated, SaveUserAction } from "./SaveUserAction.js";
import { ISaveFcmTokenAction, SaveFcmTokenAction } from "./SaveFcmTokenAction.js";
import { IGetMetricsAction, GetMetricsAction } from "./GetMetricsAction.js";
import { IMerchantRepository } from "../../../merchants/core/repository/IMerchantRepository.js";
import {
  IGetUserByUsernameAction,
  GetUserByUsernameAction,
} from "./GetUserByUsernameAction.js";
import {
  IGetCurrentUserAction,
  GetCurrentUserAction,
} from "./GetCurrentUserAction.js";
import { IPushNotificationRepository } from "../../../pushNotifications/core/repository/IPushNotificationRepository.js";
import {
  ILinkSubscriptionAction,
  LinkSubscriptionAction,
} from "./LinkSubscriptionAction.js";
import {
  IRefreshTokenAction,
  RefreshTokenAction,
} from "./RefreshTokenAction.js";
import { IRefreshTokenRepository } from "../repository/IRefreshTokenRepository.js";
import { ISubscriptionPlanRepository } from "../../../subscriptionPlan/core/repository/ISubscriptionPlanRepository.js";
import { IPaymentRepository } from "../../../payment/core/repository/IPaymentRepository.js";
import { MercadoPagoSyncService } from "../../../../services/mercadopagoService/core/service/mercadoPagoSyncService.js";
import { MercadoPagoGateway } from "../../../../services/mercadopagoService/core/gateway/mercadoPagoGateway.js";
import { IInternalMemberRepository } from "../../../internalMembers/core/repository/IInternalMemberRepository.js";
import {
  IUploadAvatarAction,
  UploadAvatarAction,
} from "./UploadAvatarAction.js";
import {
  DeactivateAccountAction,
  IDeactivateAccountAction,
} from "./DeactivateAccountAction.js";
import { IFileStorageService } from "../../../merchants/infrastructure/services/FileStorageService.js";
import {
  IReconcileMercadoPagoUserAction,
  ReconcileMercadoPagoUserAction,
} from "../../../subscriptionPlan/core/actions/ReconcileMercadoPagoUserAction.js";

export interface IUserActions {
  save: ISaveUserAction;
  edit: IEditUserAction;
  remove: IRemoveUserAction;
  getAll: IGetAllUsersAction;
  getUsersBirthdays: IGetUsersBirthdaysAction;
  getOne: IGetOneUserAction;
  getById: IGetUserByIdAction;
  login: ILoginUserAction;
  refreshToken: IRefreshTokenAction;
  saveFcmToken: ISaveFcmTokenAction;
  getMetrics: IGetMetricsAction;
  getByUsername: IGetUserByUsernameAction;
  getCurrentUser: IGetCurrentUserAction;
  linkSubscription: ILinkSubscriptionAction;
  reconcileMercadoPagoUser: IReconcileMercadoPagoUserAction;
  uploadAvatar: IUploadAvatarAction;
  deactivateAccount: IDeactivateAccountAction;
}
export const getUserActions = (
  UserRepository: IUserRepository,
  hashService: IHashService,
  refreshTokenRepository: IRefreshTokenRepository,
  merchantsRepository: IMerchantRepository,
  notificationsRepository: IPushNotificationRepository,
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  paymentRepository: IPaymentRepository,
  mercadoPagoSyncService: MercadoPagoSyncService,
  internalMemberRepository: IInternalMemberRepository,
  fileStorageService: IFileStorageService,
  mercadoPagoGateway: MercadoPagoGateway,
  onUserCreated?: OnUserCreated
) => {
  const UserActions: IUserActions = {
    save: SaveUserAction(UserRepository, hashService, onUserCreated),
    edit: EditUserAction(UserRepository, hashService, subscriptionPlanRepository),
    remove: RemoveUserAction(UserRepository),
    getAll: GetAllUsersAction(UserRepository),
    getUsersBirthdays: GetUsersBirthdaysAction(UserRepository),
    getById: GetUserByIdAction(UserRepository),
    getOne: GetOneUserAction(UserRepository),
    login: LoginUserAction(UserRepository, hashService, refreshTokenRepository),
    refreshToken: RefreshTokenAction(refreshTokenRepository, UserRepository),
    saveFcmToken: SaveFcmTokenAction(UserRepository),
    getMetrics: GetMetricsAction(
      UserRepository,
      merchantsRepository,
      notificationsRepository
    ),
    getByUsername: GetUserByUsernameAction(
      UserRepository,
      subscriptionPlanRepository,
      paymentRepository,
      internalMemberRepository
    ),
    getCurrentUser: GetCurrentUserAction(
      UserRepository,
      subscriptionPlanRepository,
      paymentRepository
    ),
    linkSubscription: LinkSubscriptionAction(
      UserRepository,
      subscriptionPlanRepository,
      paymentRepository,
      mercadoPagoGateway
    ),
    reconcileMercadoPagoUser: ReconcileMercadoPagoUserAction(
      mercadoPagoSyncService,
      subscriptionPlanRepository,
      paymentRepository,
      UserRepository
    ),
    uploadAvatar: UploadAvatarAction(UserRepository, fileStorageService),
    deactivateAccount: DeactivateAccountAction(
      UserRepository,
      refreshTokenRepository,
    ),
  };
  return UserActions;
};
