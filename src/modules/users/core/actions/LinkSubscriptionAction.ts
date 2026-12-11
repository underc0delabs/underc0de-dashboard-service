import { IUserRepository } from "../repository/IMongoUserRepository.js";
import { ISubscriptionPlanRepository } from "../../../subscriptionPlan/core/repository/ISubscriptionPlanRepository.js";
import { IPaymentRepository } from "../../../payment/core/repository/IPaymentRepository.js";
import { MercadoPagoGateway } from "../../../../services/mercadopagoService/core/gateway/mercadoPagoGateway.js";
import { findPreapprovalByPayerEmail } from "../../../subscriptionPlan/core/domain/findPreapprovalByPayerEmail.js";
import {
  isTerminalSubscriptionStatus,
  mapMpDetailStatusToModel,
} from "../../../subscriptionPlan/core/domain/subscriptionStatusPolicy.js";
import {
  isValidMpPreapprovalId,
  mpPayerEmail,
  proveMpOwnership,
} from "../../../subscriptionPlan/core/domain/mercadoPagoOwnership.js";
import { resolveIsProAfterMpSync } from "../domain/userVipPolicy.js";
import {
  classifyMpPreapproval,
  effectivePlanKind,
  logUnknownPlanKind,
  mpPlanKindColumns,
  mpSubscriptionGivesPro,
} from "../../../subscriptionPlan/core/domain/mpPlanKind.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Error de vinculación: 400 con un texto para el usuario (nunca 500).
 * Para "no existe", "no está activa" y "es de otra cuenta" se usa SIEMPRE el mismo mensaje, para
 * que el endpoint no sirva de oráculo de quién paga.
 */
export class SubscriptionLinkException extends CodedError {
  constructor(message: string = LINK_GENERIC_MESSAGE) {
    super(ERROR_CODES.SUB_LINK_FAILED, message, 400, "SubscriptionLinkException");
  }
}

export const LINK_GENERIC_MESSAGE =
  "No pudimos vincular esa suscripción a tu cuenta. Verificá que esté activa y que la hayas iniciado desde la app. Si la pagaste por otro medio, escribinos a soporte para vincularla.";

export interface ILinkSubscriptionAction {
  execute: (body: {
    suscriptionCode: string;
    userId: string;
    email?: string;
    /**
     * Solo para el panel (admin ya verificó al pagador). Nunca se arma desde el body de un usuario.
     * Saltea la prueba de dueño, pero tampoco permite quitarle la suscripción a otra cuenta.
     */
    adminOverride?: boolean;
  }) => Promise<any>;
}

const calculateNextPaymentDate = (detail: any): Date | null => {
  if (detail?.next_payment_date) return new Date(detail.next_payment_date);
  const recurring = detail?.auto_recurring;
  if (!recurring?.start_date) return null;

  const start = new Date(recurring.start_date);
  const freq = recurring.frequency || 1;
  const type = recurring.frequency_type || "months";
  const next = new Date(start);
  if (type === "months") next.setMonth(next.getMonth() + freq);
  if (type === "days") next.setDate(next.getDate() + freq);
  return next;
};

const rowJson = (row: any) => (row?.toJSON ? row.toJSON() : row);

export const LinkSubscriptionAction = (
  UserRepository: IUserRepository,
  SubscriptionPlanRepository: ISubscriptionPlanRepository,
  PaymentRepository: IPaymentRepository,
  mercadoPagoGateway: MercadoPagoGateway
): ILinkSubscriptionAction => {
  const linkedUserIdOf = async (preapprovalId: string) => {
    const row = rowJson(
      await SubscriptionPlanRepository.getOne({ mpPreapprovalId: preapprovalId })
    );
    return { row, linkedUserId: row?.userId ?? null };
  };

  return {
    execute: async (body) => {
      const codeOrEmail = String(body?.suscriptionCode ?? "").trim();
      if (!codeOrEmail) {
        throw new SubscriptionLinkException(
          "El email o código de suscripción es obligatorio"
        );
      }
      const lookupByEmail = codeOrEmail.includes("@");
      if (!lookupByEmail && !isValidMpPreapprovalId(codeOrEmail)) {
        throw new SubscriptionLinkException();
      }
      if (lookupByEmail && codeOrEmail.length > 254) {
        throw new SubscriptionLinkException();
      }

      const userId = String(body.userId ?? "").trim();
      if (!userId) {
        throw new CodedError(ERROR_CODES.AUTH_NO_TOKEN, "Usuario no autenticado", 401);
      }

      const user = await UserRepository.getById(userId);
      if (!user) {
        throw new CodedError(ERROR_CODES.USR_NOT_FOUND, "Usuario no encontrado", 404);
      }

      const userEmail = String((user as any).email ?? "").trim().toLowerCase();
      const bodyEmail = body.email?.trim?.().toLowerCase();
      if (bodyEmail && userEmail && bodyEmail !== userEmail) {
        throw new SubscriptionLinkException(
          "El email no coincide con el usuario autenticado"
        );
      }

      const adminOverride = body.adminOverride === true;

      /** Detalle de MP + prueba de dueño. Null si no se puede vincular (por cualquier motivo). */
      const verify = async (preapprovalId: string) => {
        const detail = await mercadoPagoGateway.getPreapprovalById(preapprovalId);
        if (!detail) return null;
        const { row, linkedUserId } = await linkedUserIdOf(preapprovalId);
        // Nunca se le quita la suscripción a otra cuenta, ni siquiera desde el panel.
        if (linkedUserId != null && String(linkedUserId) !== userId) return null;
        const proof = adminOverride
          ? "admin"
          : proveMpOwnership({ userId, detail, linkedUserId });
        if (!proof) return null;
        const mappedStatus = mapMpDetailStatusToModel((detail as any).status);
        if (mappedStatus !== "ACTIVE" && mappedStatus !== "PENDING") return null;
        return { detail, row, mappedStatus, proof };
      };

      let preapprovalId = codeOrEmail;
      let verified: Awaited<ReturnType<typeof verify>> = null;

      if (lookupByEmail) {
        // Por email solo se busca el email de la propia cuenta, y el email NO es prueba: solo
        // aparecen las que tienen external_reference del usuario o fila propia. Con otro email se
        // responde lo mismo SIN consultar MP (si no, el tiempo de respuesta revelaría si ese email
        // paga). Las suscripciones viejas sin dueño las vincula el panel (adminOverride).
        if (!adminOverride && codeOrEmail.toLowerCase() !== userEmail) {
          throw new SubscriptionLinkException();
        }
        const mpSubscriptions = await mercadoPagoGateway.getSuscriptions();
        const lookup = await findPreapprovalByPayerEmail(
          mpSubscriptions,
          codeOrEmail,
          async (id) => {
            verified = await verify(id);
            return verified != null;
          }
        );
        if (lookup.kind !== "found") throw new SubscriptionLinkException();
        preapprovalId = lookup.preapprovalId;
      } else {
        verified = await verify(preapprovalId);
      }

      if (!verified) throw new SubscriptionLinkException();
      const { detail, row: subscription, mappedStatus } = verified as NonNullable<
        Awaited<ReturnType<typeof verify>>
      >;

      // Desde acá la suscripción es del usuario (probado): los mensajes específicos no filtran nada.
      if (subscription && isTerminalSubscriptionStatus(String(subscription.status ?? ""))) {
        throw new SubscriptionLinkException(
          "Esa suscripción está cancelada o finalizada. Para volver a ser PRO, creá una suscripción nueva desde la app."
        );
      }

      // Vincular una suscripción Empresa Amiga no da PRO (ver mpPlanKind.ts).
      const classification = classifyMpPreapproval(detail);
      logUnknownPlanKind("LinkSubscription", preapprovalId, classification);
      const givesPro = mpSubscriptionGivesPro(
        mappedStatus,
        effectivePlanKind(classification, subscription)
      );

      const subscriptionPayload = {
        userId: Number(userId),
        status: mappedStatus,
        startedAt: new Date(
          (detail as any).date_created || new Date().toISOString()
        ),
        nextPaymentDate: calculateNextPaymentDate(detail),
        mpPreapprovalId: preapprovalId,
        ...mpPlanKindColumns(classification),
      };

      let subscriptionId: number;
      let updatedSubscription: any;

      if (!subscription) {
        const newSubscription = rowJson(
          await SubscriptionPlanRepository.save(subscriptionPayload as any)
        );
        subscriptionId = newSubscription.id;
        updatedSubscription = newSubscription;
      } else {
        subscriptionId = subscription.id;
        await SubscriptionPlanRepository.edit(
          subscriptionPayload as any,
          subscriptionId.toString()
        );
        updatedSubscription = rowJson(
          await SubscriptionPlanRepository.getById(subscriptionId.toString())
        );
      }

      // is_pro sobre todas las suscripciones del usuario: vincular un PENDING no baja un PRO vigente.
      const refreshed = await UserRepository.getById(userId);
      const plans = (refreshed as any)?.subscriptionPlans ?? (user as any).subscriptionPlans ?? [];
      const isPro = resolveIsProAfterMpSync(givesPro, plans, preapprovalId);

      const payerId = (detail as any).payer_id;
      const payerEmail = mpPayerEmail(detail);
      const userUpdate: Record<string, unknown> = { is_pro: isPro };
      if (payerId != null) {
        const payerIdStr = String(payerId);
        const owner = await UserRepository.getOne({ mpPayerId: payerIdStr });
        const ownerId = (owner as any)?.id ?? (owner as any)?.toJSON?.()?.id;
        // mpPayerId es único: no se pisa el de otra cuenta.
        if (!owner || String(ownerId) === userId) userUpdate.mpPayerId = payerIdStr;
      }
      if (payerEmail && !String((user as any).mercadopago_email ?? "").trim()) {
        userUpdate.mercadopago_email = payerEmail;
      }
      await UserRepository.edit(userUpdate as any, userId);

      const paymentsResult = await PaymentRepository.get({
        userSubscriptionId: subscriptionId,
        page_count: 1000,
        page_number: 0,
      });
      const payments = paymentsResult?.payments || [];

      return {
        user: { ...user, ...userUpdate },
        subscription: updatedSubscription,
        payments,
      };
    },
  };
};
