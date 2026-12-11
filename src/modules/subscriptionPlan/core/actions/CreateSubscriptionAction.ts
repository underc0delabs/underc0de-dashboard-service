import axios from "axios";
import { MercadoPagoGateway } from "../../../../services/mercadopagoService/core/gateway/mercadoPagoGateway.js";
import { ISubscriptionPlanRepository } from "../repository/ISubscriptionPlanRepository.js";
import { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import { IEnvironmentRepository } from "../../../environments/core/repository/IEnvironmentRepository.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

const OWNER_PREAPPROVAL_PREFIX = "owner-";

/** Email de Mercado Pago inválido o no permitido: es un error del usuario (400), no del servidor. */
export class InvalidMercadoPagoEmailException extends CodedError {
  constructor(message: string, code: string = ERROR_CODES.MP_EMAIL_INVALID) {
    super(code, message, 400, "InvalidMercadoPagoEmailException");
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COLLECTOR_EMAIL_MESSAGE =
  "Ese es el email de la cuenta de Underc0de que cobra la suscripción. Ingresá el email de tu propia cuenta de Mercado Pago.";

import {
  mapMpCreateStatusToModel,
  mapMpDetailStatusToModel,
} from "../domain/subscriptionStatusPolicy.js";
import { isMpManagedPreapprovalId } from "../domain/subscriptionPlanHelpers.js";
import { PRO_CHECKOUT_REASON } from "../domain/mpPlanKind.js";
import { buildExternalReference } from "../domain/mercadoPagoOwnership.js";

/**
 * Política PENDING obsoleto: al iniciar un nuevo checkout, las filas PENDING del mismo usuario
 * pasan a CANCELLED (nuevo intento reemplaza el anterior).
 * Antes de cancelar se consulta MP: si el checkout anterior ya fue pagado (authorized), no se
 * cancela; se activa y se devuelve su id para no crear una suscripción duplicada.
 * Si sigue pendiente en MP también se cancela allá: si no, MP lo puede autorizar más tarde y el
 * usuario termina con dos cobros. Un fallo de MP no impide crear el checkout nuevo.
 */
const resolvePreviousPendingCheckouts = async (
  userId: number,
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  mercadoPagoGateway: MercadoPagoGateway,
  userRepository: IUserRepository
): Promise<string | null> => {
  const result = await subscriptionPlanRepository.get({
    userId,
    status: "PENDING",
    page_count: 100,
    page_number: 0,
  });
  const plans = result?.subscriptionPlans ?? [];
  for (const row of plans) {
    const plan = (row as any).toJSON?.() ?? row;
    const id = plan.id ?? (row as any).dataValues?.id;
    if (id == null) continue;

    if (isMpManagedPreapprovalId(plan.mpPreapprovalId)) {
      const preapprovalId = String(plan.mpPreapprovalId);
      let mpStatus: string | null = null;
      try {
        const detail = await mercadoPagoGateway.getPreapprovalById(preapprovalId);
        mpStatus = detail ? String(detail.status ?? "").toLowerCase() : null;
        if (mapMpDetailStatusToModel(detail?.status) === "ACTIVE") {
          await subscriptionPlanRepository.edit(
            { status: "ACTIVE" } as any,
            String(id)
          );
          await userRepository.edit({ is_pro: true } as any, String(userId));
          return preapprovalId;
        }
      } catch (error: any) {
        console.warn("[CreateSubscription] No se pudo consultar checkout previo en MP", {
          userId,
          preapprovalId,
          message: error?.message,
        });
      }

      // Solo se cancela en MP si sabemos que sigue pendiente: si la consulta falló, podría estar
      // pagado y cancelarlo le cortaría la suscripción a quien pagó.
      if (mpStatus === "pending") {
        try {
          await mercadoPagoGateway.cancelPreapproval(preapprovalId);
        } catch (error: any) {
          console.warn("[CreateSubscription] No se pudo cancelar en MP el checkout reemplazado", {
            userId,
            preapprovalId,
            message: error?.message,
          });
        }
      }
    }

    await subscriptionPlanRepository.edit(
      { status: "CANCELLED" } as any,
      String(id)
    );
  }
  return null;
};

const grantOwnerSubscription = async (
  user: any,
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  userRepository: IUserRepository
) => {
  const ownerPreapprovalId = `${OWNER_PREAPPROVAL_PREFIX}${user.id}`;
  const existing = await subscriptionPlanRepository.getOne({
    mpPreapprovalId: ownerPreapprovalId,
  });
  if (existing) {
    await subscriptionPlanRepository.edit(
      { ...existing, status: "ACTIVE" } as any,
      existing.id.toString()
    );
  } else {
    await subscriptionPlanRepository.save({
      userId: user.id,
      status: "ACTIVE",
      startedAt: new Date(),
      mpPreapprovalId: ownerPreapprovalId,
    } as any);
  }
  await userRepository.edit(
    { ...user, is_pro: true } as any,
    user.id.toString()
  );
  return { status: "ACTIVE", init_point: null, is_owner: true };
};

export interface ICreateSubscriptionAction {
  execute: (userData: { userId: string; mercadopagoEmail?: string }) => Promise<any>;
}

export const CreateSubscriptionAction = (
  mercadoPagoGateway: MercadoPagoGateway,
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  userRepository: IUserRepository,
  environmentRepository: IEnvironmentRepository
): ICreateSubscriptionAction => {
  return {
    execute: async (userData: { userId: string; mercadopagoEmail?: string }) => {
      try {
        const user = await userRepository.getById(userData.userId);
        if (!user) throw new CodedError(ERROR_CODES.USR_NOT_FOUND, "Usuario no encontrado", 404);

        const userEmail = (user as any).email?.trim?.();
        if (!userEmail) {
          throw new CodedError(
            ERROR_CODES.MP_NO_EMAIL,
            "Tu cuenta no tiene un email asociado. Completá tu perfil e intentá de nuevo.",
            400
          );
        }

        const incomingMpEmail = userData.mercadopagoEmail?.trim?.();
        if (incomingMpEmail && !EMAIL_RE.test(incomingMpEmail)) {
          throw new InvalidMercadoPagoEmailException("El email de Mercado Pago no es válido.");
        }

        const collectorEmail = process.env.MERCADO_PAGO_COLLECTOR_EMAIL?.trim().toLowerCase();
        // Dueño solo por el email de la cuenta (viene del foro). El email de Mercado Pago lo
        // escribe el usuario: si contara, cualquiera que pusiera el del cobrador sería PRO gratis.
        const isCollector = Boolean(collectorEmail) && userEmail.toLowerCase() === collectorEmail;
        if (isCollector) {
          return grantOwnerSubscription(user, subscriptionPlanRepository, userRepository);
        }

        const mpEmail =
          incomingMpEmail ||
          (user as any).mercadopago_email?.trim?.() ||
          userEmail;
        if (collectorEmail && mpEmail.toLowerCase() === collectorEmail) {
          throw new InvalidMercadoPagoEmailException(
            COLLECTOR_EMAIL_MESSAGE,
            ERROR_CODES.MP_EMAIL_IS_COLLECTOR
          );
        }
        if (incomingMpEmail) {
          await userRepository.edit(
            { mercadopago_email: incomingMpEmail } as any,
            userData.userId
          );
        }

        let transactionAmountRaw: string | number | undefined;
        try {
          const envRow = await environmentRepository.getByKey("MERCADO_PAGO_PRICE");
          transactionAmountRaw = envRow?.value;
        } catch {
          transactionAmountRaw = undefined;
        }
        transactionAmountRaw = transactionAmountRaw ?? process.env.MERCADO_PAGO_PRICE;
        if (transactionAmountRaw == null || String(transactionAmountRaw).trim() === "") {
          throw new CodedError(
            ERROR_CODES.MP_PRICE_NOT_CONFIGURED,
            "La suscripción PRO no está disponible en este momento (falta configurar el precio).",
            500
          );
        }
        const transactionAmount = Number(transactionAmountRaw);
        const alreadyPaidPreapprovalId = await resolvePreviousPendingCheckouts(
          user.id,
          subscriptionPlanRepository,
          mercadoPagoGateway,
          userRepository
        );
        if (alreadyPaidPreapprovalId) {
          // is_owner + sin url: la app ya lo trata como "PRO activo, recargar" sin abrir checkout.
          return {
            status: "ACTIVE",
            init_point: null,
            preapproval_id: alreadyPaidPreapprovalId,
            already_active: true,
            is_owner: true,
          };
        }

        const response = await mercadoPagoGateway.createPreapproval(
          mpEmail,
          transactionAmount,
          buildExternalReference(user.id)
        );
        const { id, init_point, status } = response;
        const modelStatus = mapMpCreateStatusToModel(status);
        await subscriptionPlanRepository.save({
          userId: user.id,
          status: modelStatus,
          startedAt: new Date(),
          mpPreapprovalId: id,
          // Este backend solo crea checkouts de PRO (ver mpPlanKind.ts).
          planKind: "pro",
          mpAmount: Number.isFinite(transactionAmount) && transactionAmount > 0 ? transactionAmount : null,
          mpReason: PRO_CHECKOUT_REASON,
        } as any);
        return {
          init_point,
          preapproval_id: id,
          status,
        };
      } catch (error) {
        if (axios.isAxiosError(error)) {
          const msg = String(error.response?.data?.message ?? error.response?.data?.error ?? error.message);
          if (/payer and collector cannot be the same/i.test(msg)) {
            // Nunca otorgar PRO por esto: el pagador es la cuenta cobradora.
            throw new InvalidMercadoPagoEmailException(
              COLLECTOR_EMAIL_MESSAGE,
              ERROR_CODES.MP_EMAIL_IS_COLLECTOR
            );
          }
          throw new CodedError(
            ERROR_CODES.MP_API_ERROR,
            `Mercado Pago no pudo crear la suscripción: ${msg}`,
            422
          );
        }
        throw error;
      }
    },
  };
};
