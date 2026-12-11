import { MercadoPagoSyncService } from "../../../../services/mercadopagoService/core/service/mercadoPagoSyncService.js";
import { ISubscriptionPlanRepository } from "../repository/ISubscriptionPlanRepository.js";
import { IPaymentRepository } from "../../../payment/core/repository/IPaymentRepository.js";
import { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import {
  calculateNextPaymentDateFromMpDetail,
  isMercadoPagoProvider,
  isMpManagedPreapprovalId,
} from "../domain/subscriptionPlanHelpers.js";
import { mapMpDetailStatusToModel } from "../domain/subscriptionStatusPolicy.js";
import {
  mpPayerEmail,
  parseExternalReferenceUserId,
} from "../domain/mercadoPagoOwnership.js";
import {
  resolveIsProAfterMpSync,
  userHasActiveInternalGrant,
} from "../../../users/core/domain/userVipPolicy.js";
import {
  classifyMpPreapproval,
  effectivePlanKind,
  logUnknownPlanKind,
  mpPlanKindColumns,
  mpSubscriptionGivesPro,
  planRowGivesPro,
  readMpPlanKindConfig,
} from "../domain/mpPlanKind.js";

/**
 * `preapproval/search` puede devolver una lista incompleta; antes de cancelar un plan ACTIVE que
 * no figura como authorized se consulta su detalle en MP. Si sigue authorized se agrega al set
 * (para que tampoco se revoque is_pro) y no se cancela. Si la consulta falla, no se cancela.
 */
const isStillAuthorizedInMp = async (
  mpId: string,
  mpAuthorizedIds: Set<string>,
  mercadoPagoSyncService: MercadoPagoSyncService
): Promise<boolean> => {
  try {
    const detail = await mercadoPagoSyncService.getPreapprovalById(mpId);
    if (String(detail?.status ?? "").toLowerCase() === "authorized") {
      mpAuthorizedIds.add(mpId);
      return true;
    }
    return false;
  } catch (error: any) {
    console.warn("[MP SYNC] No se pudo verificar plan en MP; no se cancela", {
      mpPreapprovalId: mpId,
      message: error?.message,
    });
    mpAuthorizedIds.add(mpId);
    return true;
  }
};

const cancelStaleActiveMpPlans = async (
  mpAuthorizedIds: Set<string>,
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  mercadoPagoSyncService: MercadoPagoSyncService
): Promise<number> => {
  let cancelled = 0;
  let page = 0;
  const pageSize = 500;

  while (true) {
    const result = await subscriptionPlanRepository.get({
      status: "ACTIVE",
      page_count: pageSize,
      page_number: page,
    });
    const plans = result?.subscriptionPlans ?? [];
    if (!plans.length) break;

    for (const row of plans) {
      const plan = (row as any).toJSON?.() ?? row;
      if (!isMercadoPagoProvider(plan.provider)) continue;
      const mpId = String(plan.mpPreapprovalId ?? "");
      if (!isMpManagedPreapprovalId(mpId)) continue;
      if (mpAuthorizedIds.has(mpId)) continue;
      if (await isStillAuthorizedInMp(mpId, mpAuthorizedIds, mercadoPagoSyncService)) {
        continue;
      }

      await subscriptionPlanRepository.edit(
        { status: "CANCELLED" } as any,
        String(plan.id)
      );
      cancelled++;
      console.log("[MP SYNC] Cancelled stale ACTIVE plan (not authorized in MP)", {
        planId: plan.id,
        mpPreapprovalId: mpId,
        userId: plan.userId,
      });
    }

    if (plans.length < pageSize) break;
    page++;
  }

  return cancelled;
};

const cancelUserStaleActiveMpPlans = async (
  userId: number | string,
  mpAuthorizedIds: Set<string>,
  subscriptionPlanRepository: ISubscriptionPlanRepository
): Promise<void> => {
  const result = await subscriptionPlanRepository.get({
    userId,
    status: "ACTIVE",
    page_count: 50,
    page_number: 0,
  });
  const plans = result?.subscriptionPlans ?? [];
  for (const row of plans) {
    const plan = (row as any).toJSON?.() ?? row;
    if (!isMercadoPagoProvider(plan.provider)) continue;
    const mpId = String(plan.mpPreapprovalId ?? "");
    if (!isMpManagedPreapprovalId(mpId)) continue;
    if (mpAuthorizedIds.has(mpId)) continue;
    await subscriptionPlanRepository.edit(
      { status: "CANCELLED" } as any,
      String(plan.id)
    );
  }
};

/**
 * Dueño probado de un preapproval sin usuario: solo el external_reference (lo pone el backend al
 * crear el checkout; el pagador no lo elige).
 * Nunca por email (ni `mercadopago_email`, que escribe el usuario, ni el email de la cuenta, que
 * viene del foro sin verificar) ni por `mpPayerId`: no se puede saber si ese payer_id quedó
 * vinculado con una prueba fuerte (antes se vinculaba por email). Esos casos se loguean para
 * revisarlos y vincularlos a mano desde el panel.
 */
export const findProvenOwner = async (
  mpSub: any,
  payerEmail: string | null | undefined,
  userRepository: IUserRepository
): Promise<any | null> => {
  const refUserId = parseExternalReferenceUserId(mpSub?.external_reference);
  if (refUserId != null) {
    return (await userRepository.getById(refUserId)) ?? null;
  }
  const hints: Record<string, unknown> = {};
  if (mpSub?.payer_id != null) {
    const byPayer = await userRepository.getOne({ mpPayerId: String(mpSub.payer_id) });
    const id = (byPayer as any)?.id ?? (byPayer as any)?.toJSON?.()?.id;
    if (id != null) hints.candidatoPorPayerId = id;
  }
  const email = mpPayerEmail({ payer_email: payerEmail });
  if (email) {
    const byEmail = await userRepository.getOneByEmailIgnoreCase(email);
    if (byEmail?.id != null) hints.candidatoPorEmailDeCuenta = byEmail.id;
  }
  if (Object.keys(hints).length) {
    // Sin email ni payer_id en el log: solo ids internos para revisar a mano en el panel.
    console.warn("[MP SYNC] suscripción sin dueño ni external_reference; vincular a mano si corresponde", {
      preapprovalId: String(mpSub?.id ?? ""),
      status: mpSub?.status,
      ...hints,
    });
  }
  return null;
};

/** Evita dos sync simultáneos (cron nocturno + botón del panel) dentro del mismo proceso. */
let syncInProgress = false;

export interface ISyncMercadoPagoSubscriptionsAction {
  execute: () => Promise<any>;
}

export const SyncMercadoPagoSubscriptionsAction = (
  mercadoPagoSyncService: MercadoPagoSyncService,
  subscriptionPlanRepository: ISubscriptionPlanRepository,
  paymentRepository: IPaymentRepository,
  userRepository: IUserRepository
): ISyncMercadoPagoSubscriptionsAction => {
  return {
    execute: async () => {
      if (syncInProgress) {
        throw new Error("Ya hay una sincronización con Mercado Pago en curso");
      }
      syncInProgress = true;
      try {
        return await runSync();
      } finally {
        syncInProgress = false;
      }
    },
  };

  async function runSync() {
      const mpSubscriptions = await mercadoPagoSyncService.syncSubscriptions();
      console.log("[MP SYNC] Suscripciones desde MP:", mpSubscriptions.length);

      let subscriptionsCreated = 0;
      let subscriptionsUpdated = 0;
      let paymentsSaved = 0;
      let subscriptionsFailed = 0;
      const planKindConfig = readMpPlanKindConfig();
      const planKindCounts: Record<string, number> = { pro: 0, empresa_amiga: 0, unknown: 0 };

      if (mpSubscriptions.length > 0) {
      for (const mpSub of mpSubscriptions) {
        const preapprovalId = String(mpSub.id);
        try {

        const existing = await subscriptionPlanRepository.getOne({
          mpPreapprovalId: preapprovalId,
        });
        const existingUserId =
          existing?.userId ??
          (existing as any)?.toJSON?.()?.userId ??
          (typeof (existing as any)?.get === "function"
            ? (existing as any).get("userId")
            : null);

        let payerEmail =
          (mpSub as any).payer_email?.trim?.() ||
          (mpSub as any).payer_email_address?.trim?.();
        if (!payerEmail) {
          const detail = await mercadoPagoSyncService.getPreapprovalById(preapprovalId);
          const d = detail as any;
          payerEmail = (
            d?.payer_email ||
            d?.payer_email_address ||
            d?.payer?.email
          )?.trim?.();
        }

        const mpPayments = await mercadoPagoSyncService.syncPayments(mpSub);
        if (!payerEmail && mpPayments?.length) {
          const firstPayment = mpPayments[0] as any;
          payerEmail = (
            firstPayment?.payer?.email ||
            firstPayment?.payer_email ||
            firstPayment?.payer?.email_address
          )?.trim?.();
        }

        // Dueño: si la fila ya tiene usuario, se respeta. Si no, solo se asigna por el
        // external_reference del checkout. Ni emails ni payer_id (ver findProvenOwner).
        let user =
          existingUserId != null
            ? await userRepository.getById(String(existingUserId))
            : null;
        if (existingUserId == null) {
          user = await findProvenOwner(mpSub, payerEmail, userRepository);
        } else {
          const refUserId = parseExternalReferenceUserId((mpSub as any).external_reference);
          if (refUserId != null && refUserId !== String(existingUserId)) {
            console.warn("[MP SYNC] external_reference no coincide con el dueño de la fila; no se reasigna", {
              preapprovalId,
              userId: existingUserId,
              externalReferenceUserId: refUserId,
            });
          }
        }

        // PRO o Empresa Amiga (Empresa Amiga no da PRO). Ver mpPlanKind.ts.
        const classification = classifyMpPreapproval(mpSub, planKindConfig);
        logUnknownPlanKind("MP SYNC", preapprovalId, classification);
        const planKind = effectivePlanKind(classification, existing);
        planKindCounts[planKind ?? "unknown"]++;

        const subscriptionPayload = {
          userId: user?.id ?? existingUserId ?? null,
          status: mapMpDetailStatusToModel(mpSub.status),
          startedAt: new Date(mpSub.date_created),
          nextPaymentDate: calculateNextPaymentDateFromMpDetail(mpSub),
          mpPreapprovalId: preapprovalId,
          provider: "mercadopago",
          ...mpPlanKindColumns(classification),
        };
        let persistedSubscription;
        if (!existing) {
          persistedSubscription =
            await subscriptionPlanRepository.save(subscriptionPayload as any);
          subscriptionsCreated++;
        } else {
          await subscriptionPlanRepository.edit(
            subscriptionPayload as any,
            existing.id.toString()
          );
          persistedSubscription = existing;
          subscriptionsUpdated++;
        }

        const effectiveUserId = subscriptionPayload.userId;
        if (effectiveUserId != null) {
          // is_pro sobre TODAS las suscripciones del usuario (no solo esta): un PENDING nuevo o un
          // checkout viejo cancelado no bajan el PRO de otra suscripción autorizada.
          const freshUser = await userRepository.getById(String(effectiveUserId));
          const plans = (freshUser as any)?.subscriptionPlans ?? [];
          const userUpdatePayload: Record<string, unknown> = {
            is_pro: resolveIsProAfterMpSync(
              mpSubscriptionGivesPro(subscriptionPayload.status, planKind),
              plans,
              preapprovalId
            ),
          };
          // mpPayerId es único: si el pagador ya está vinculado a otro usuario (p. ej. una
          // persona que paga dos cuentas), no se pisa y se deja registrado para revisión.
          if (mpSub.payer_id != null) {
            const payerId = String(mpSub.payer_id);
            const owner = await userRepository.getOne({ mpPayerId: payerId });
            const ownerId = (owner as any)?.id ?? (owner as any)?.toJSON?.()?.id;
            if (!owner || String(ownerId) === String(effectiveUserId)) {
              userUpdatePayload.mpPayerId = payerId;
            } else {
              console.warn("[MP SYNC] payer_id ya vinculado a otro usuario; no se reasigna", {
                preapprovalId,
                payerId,
                userId: effectiveUserId,
                vinculadoA: ownerId,
              });
            }
          }
          const hasMercadopagoEmail = (user as any)?.mercadopago_email?.trim?.();
          if (payerEmail && !hasMercadopagoEmail) {
            userUpdatePayload.mercadopago_email = payerEmail;
          }
          const [affectedRows] = (await userRepository.edit(
            userUpdatePayload as any,
            String(effectiveUserId)
          )) as [number];
        }

        for (const mpPayment of mpPayments) {
          const mpPaymentId = String(mpPayment.id);
          const exists = await paymentRepository.getOne({
            mpPaymentId: mpPaymentId,
          });

          if (exists) continue;

          await paymentRepository.save({
            userSubscriptionId: persistedSubscription.id,
            status: mpPayment.status,
            mpPaymentId: mpPaymentId,
            amount: mpPayment.transaction_amount,
            currency: mpPayment.currency_id || "ARS",
            paidAt: mpPayment.date_approved
              ? new Date(mpPayment.date_approved)
              : new Date(mpPayment.date_created || ""),
          } as any);

          paymentsSaved++;
        }
        } catch (error: any) {
          subscriptionsFailed++;
          console.error("[MP SYNC] Error procesando suscripción; se continúa con las demás", {
            preapprovalId,
            message: error?.message ?? String(error),
          });
        }
      }
      }

      const mpAuthorizedIds = new Set(
        mpSubscriptions
          .filter((s: any) => s.status === "authorized")
          .map((s: any) => String(s.id))
      );

      let revokedCount = 0;
      let stalePlansCancelled = 0;

      stalePlansCancelled = await cancelStaleActiveMpPlans(
        mpAuthorizedIds,
        subscriptionPlanRepository,
        mercadoPagoSyncService
      );

      const proUsersResult = await userRepository.get({ is_pro: true });
      const proUsers = proUsersResult?.users ?? [];
      for (const u of proUsers) {
        const userJson = u.toJSON ? u.toJSON() : u;
        const plans = userJson.subscriptionPlans ?? [];
        const hasInternalPlan = userHasActiveInternalGrant(plans);
        if (hasInternalPlan) continue;
        const hasActiveApple = plans.some(
          (p: any) => p.status === "ACTIVE" && p.provider === "apple"
        );
        if (hasActiveApple) continue;
        // Empresa Amiga autorizada no da PRO (tipo desconocido sí: no se quita por duda).
        const hasActiveInMp = plans.some(
          (p: any) =>
            p.status === "ACTIVE" &&
            mpAuthorizedIds.has(String(p.mpPreapprovalId ?? "")) &&
            planRowGivesPro(p)
        );
        if (hasActiveInMp) continue;

        const onlyEmpresaAmiga = plans.some(
          (p: any) =>
            p.status === "ACTIVE" &&
            mpAuthorizedIds.has(String(p.mpPreapprovalId ?? "")) &&
            !planRowGivesPro(p)
        );
        await cancelUserStaleActiveMpPlans(
          userJson.id,
          mpAuthorizedIds,
          subscriptionPlanRepository
        );
        await userRepository.edit(
          { ...userJson, is_pro: false } as any,
          String(userJson.id)
        );
        revokedCount++;
        console.log(
          onlyEmpresaAmiga
            ? "[MP SYNC] Revoked is_pro (solo tiene Empresa Amiga, que no da PRO)"
            : "[MP SYNC] Revoked is_pro (no active subscription in MP)",
          { userId: userJson.id }
        );
      }

      return {
        success: true,
        subscriptionsCreated,
        subscriptionsUpdated,
        paymentsSaved,
        usersRevoked: revokedCount,
        stalePlansCancelled,
        subscriptionsFailed,
        planKinds: planKindCounts,
      };
  }
};
