import { DependencyManager } from "../../../../dependencyManager.js";
import { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { IHashService } from "../../../users/core/services/IHashService.js";
import { IInternalMemberRepository } from "../../core/repository/IInternalMemberRepository.js";
import { ISubscriptionPlanRepository } from "../../../subscriptionPlan/core/repository/ISubscriptionPlanRepository.js";
import { IPaymentRepository } from "../../../payment/core/repository/IPaymentRepository.js";
import { MercadoPagoGateway } from "../../../../services/mercadopagoService/core/gateway/mercadoPagoGateway.js";
import { LinkSubscriptionAction } from "../../../users/core/actions/LinkSubscriptionAction.js";
import { ProvisionAppUserAndMemberAction } from "../../core/actions/ProvisionAppUserAndMemberAction.js";
import { GetMemberBundleByAppUserIdAction } from "../../core/actions/GetMemberBundleByAppUserIdAction.js";
import { PatchForumLinkByAppUserIdAction } from "../../core/actions/PatchForumLinkByAppUserIdAction.js";
import { PatchMercadoPagoByAppUserIdAction } from "../../core/actions/PatchMercadoPagoByAppUserIdAction.js";
import { LinkSubscriptionForAppUserAction } from "../../core/actions/LinkSubscriptionForAppUserAction.js";
import { AdminForumAccountLinkActions } from "../../core/actions/AdminForumAccountLinkActions.js";
import { AdminMemberControllers } from "./AdminMemberControllers.js";
import { sequelize } from "../../../../server/DbConnection.js";
import {
  findForumMemberById,
  findForumMembersByNameOrEmail,
  ForumMemberRow,
} from "../../../../helpers/forumSmfDb.js";
import type { ForumMember } from "../../../forumLink/core/forumLinkPolicy.js";
import { forgetForumMember } from "../../../forumLink/core/forumAccountResolver.js";
import { ForumLinkRepository } from "../../../forumLink/infrastructure/forumLinkRepository.js";

const toForumMember = (m: ForumMemberRow): ForumMember => ({
  idMember: m.idMember,
  memberName: m.memberName,
  email: m.email,
  registeredAt: Number(m.registeredAt ?? 0),
  isActivated: m.isActivated,
});

export const getAdminMemberControllers = (dependencyManager: DependencyManager) => {
  const userRepository = dependencyManager.resolve(
    "userRepository"
  ) as IUserRepository;
  const hashService = dependencyManager.resolve("hashService") as IHashService;
  const internalMemberRepository = dependencyManager.resolve(
    "internalMemberRepository"
  ) as IInternalMemberRepository;
  const subscriptionPlanRepository = dependencyManager.resolve(
    "subscriptionPlanRepository"
  ) as ISubscriptionPlanRepository;
  const paymentRepository = dependencyManager.resolve(
    "paymentRepository"
  ) as IPaymentRepository;
  const mercadoPagoGateway = dependencyManager.resolve(
    "mercadoPagoGateway"
  ) as MercadoPagoGateway;

  const provision = ProvisionAppUserAndMemberAction(
    hashService,
    internalMemberRepository,
    async (username, email) =>
      (await findForumMembersByNameOrEmail(username, email, 10)).map(toForumMember)
  );
  const forumLinks = AdminForumAccountLinkActions({
    findUser: async (appUserId) => {
      const u: any = await userRepository.getById(String(appUserId));
      if (!u) return null;
      return {
        id: Number(u.id),
        username: typeof u.username === "string" ? u.username : null,
        status: typeof u.status === "boolean" ? u.status : null,
      };
    },
    findMember: async (idMember) => {
      const m = await findForumMemberById(idMember);
      return m ? toForumMember(m) : null;
    },
    links: ForumLinkRepository(),
    internalMembers: internalMemberRepository,
    inTransaction: (fn) => sequelize.transaction((t) => fn(t)),
    forget: forgetForumMember,
  });
  const getBundle = GetMemberBundleByAppUserIdAction(
    userRepository,
    internalMemberRepository,
    subscriptionPlanRepository
  );
  const patchForum = PatchForumLinkByAppUserIdAction(
    userRepository,
    internalMemberRepository
  );
  const patchMp = PatchMercadoPagoByAppUserIdAction(
    userRepository,
    internalMemberRepository
  );
  const linkSubscription = LinkSubscriptionAction(
    userRepository,
    subscriptionPlanRepository,
    paymentRepository,
    mercadoPagoGateway
  );
  const linkSub = LinkSubscriptionForAppUserAction(
    userRepository,
    internalMemberRepository,
    linkSubscription,
    subscriptionPlanRepository
  );

  return AdminMemberControllers(
    provision,
    getBundle,
    patchForum,
    patchMp,
    linkSub,
    forumLinks
  );
};
