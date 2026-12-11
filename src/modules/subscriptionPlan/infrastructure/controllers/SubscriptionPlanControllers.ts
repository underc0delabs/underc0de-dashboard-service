import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { createHashMap } from "../../../../helpers/utils.js";
import { ISubscriptionPlanActions } from "../../core/actions/actionsProvider.js";
import { InvalidIdException } from "../../core/exceptions/InvalidIdException.js";
import { SubscriptionPlanNotExistException } from "../../core/exceptions/SubscriptionPlanNotExistException.js";
import { NoActiveSubscriptionToCancelError, AppleSubscriptionManageInSettingsError } from "../../core/actions/CancelSubscriptionAction.js";
import { InvalidMercadoPagoEmailException } from "../../core/actions/CreateSubscriptionAction.js";
import { describeCreateFailure } from "./describeCreateFailure.js";
import { AppleIapError, normalizeAppleEnvironment } from "../../../../services/appleIap/verifyAppleJws.js";
import type { IHandleAppleNotificationAction } from "../../core/actions/HandleAppleNotificationAction.js";

/**
 * Rechazo de verify/restore de Apple: 400 con el mensaje del error si es un rechazo conocido
 * (AppleIapError), 500 genérico si no. Siempre deja en el log el motivo corto, el userId y el
 * environment; nunca el JWS ni datos personales.
 */
const respondAppleRejection = (
  res: Response,
  error: Error,
  context: { endpoint: "verify" | "restore"; userId: unknown; claimedEnvironment: unknown },
) => {
  const isKnown = error instanceof AppleIapError;
  const reason = isKnown
    ? error.reason
    : error?.message === "Usuario no encontrado"
      ? "user_not_found"
      : "internal";
  const log = reason === "internal" ? console.error : console.warn;
  log(`[APPLE IAP] ${context.endpoint} rechazado`, {
    reason,
    userId: Number(context.userId) || null,
    environment: isKnown ? (error as AppleIapError).environment ?? null : null,
    claimedEnvironment: normalizeAppleEnvironment(context.claimedEnvironment),
    ...(reason === "internal" ? { errorName: error?.name ?? null } : {}),
  });
  if (reason === "internal") {
    return ErrorResponse(res, error, 500);
  }
  return ErrorResponse(res, error, 400);
};

const SUBSCRIPTION_SUCCESS_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="1;url=underc0de://subscriptions/success"><title>Pago completado</title></head><body style="font-family:sans-serif;text-align:center;padding:2rem;"><h1>Pago completado</h1><p>Volviendo a la app...</p><script>setTimeout(function(){window.location.href="underc0de://subscriptions/success";},800);</script></body></html>`;

const name = 'Plan de suscripción'
const pronoun = 'o'
export const SubscriptionPlanControllers = ({
    save,
    edit,
    remove,
    getAll,
    getById,
    syncMercadoPago,
    createSubscription,
    confirmSubscription,
    syncSubscriptionByPreapprovalId,
    refreshSubscriptionStatus,
    cancelSubscription,
    verifyAppleSubscription,
    restoreAppleSubscription,
  }: ISubscriptionPlanActions,
  handleAppleNotification?: IHandleAppleNotificationAction,
) => {
    
  const errorResponses = createHashMap({
    [SubscriptionPlanNotExistException.name]: (res:Response, error: Error) => ErrorResponse(res,error,404),
    [InvalidIdException.name]:(res:Response, error: Error) => ErrorResponse(res,error,400),
    [InvalidMercadoPagoEmailException.name]: (res: Response, error: Error) => ErrorResponse(res, error, 400),
  }, (res:Response, error: Error,) => ErrorResponse(res,error)) as any
  return {
    createSubscription(req: Request, res: Response) {
      const auth = (req as any).auth;
      if (!auth?.id) {
        return ErrorResponse(res, new Error("No hay token en la petición") as any, 401);
      }
      const body = (req.body || {}) as { mercadopago_email?: string };
      const mercadopagoEmail = typeof body.mercadopago_email === "string"
        ? body.mercadopago_email.trim() || undefined
        : undefined;
      const saveExecution = createSubscription.execute({
        userId: auth.id,
        mercadopagoEmail,
      });
      saveExecution.then(subscriptionPlan => {
        const message=`${name} cread${pronoun} correctamente`
        SuccessResponse(res,201,message,subscriptionPlan)
      }).catch(error => {
        const status = Number(error?.status) || 500
        if (status >= 500) {
          // Causa del 500 sin datos personales: ni mensaje (puede traer el email o SQL con
          // valores) ni body. Solo tipo de error, códigos y status de Mercado Pago.
          console.error("[subscriptions/create] fallo", describeCreateFailure(error, auth.id))
        }
        errorResponses[error.name](res, error)
      })
    },
    edit(req: Request, res: Response) {
      const editExecution = edit.execute(req.body, req.params.id)
      editExecution.then(subscriptionPlan => {
        const message =`${name} editad${pronoun} correctamente`
        SuccessResponse(res,200,message,subscriptionPlan)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    remove(req: Request, res: Response) {
      const deleteExecution = remove.execute(req.params.id)
      deleteExecution.then(subscriptionPlan => {
        const message = `${name} eliminad${pronoun} correctamente`
        SuccessResponse(res, 200, message, subscriptionPlan)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    get(req: Request, res: Response) {
      const getExecution = getAll.execute(req.query)
      getExecution.then(({subscriptionPlans, pagination}) => {
        const message = `${name}s obtenid${pronoun}s con exito`
        SuccessResponse(res,200,message,subscriptionPlans,pagination)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    getById(req: Request, res: Response) {
      const getByIdExecution = getById.execute(req.params.id)
      const message=`${name} obtenid${pronoun} con exito`
      getByIdExecution.then(subscriptionPlan => {
        SuccessResponse(res,200,message,subscriptionPlan)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    syncMercadoPago(req: Request, res: Response) {
      const syncExecution = syncMercadoPago.execute()
      syncExecution.then(result => {
        const message = "Sincronización de Mercado Pago completada"
        SuccessResponse(res, 200, message, result)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    confirmSubscription(req: Request, res: Response) {
      const confirmExecution = confirmSubscription.execute(req.body)
      confirmExecution.then(result => {
        const message = "Suscripción confirmada"
        SuccessResponse(res, 200, message, result)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    handleWebhook(req: Request, res: Response) {
      const body = req.body ?? {};
      confirmSubscription.execute(body)
        .then((result) => {
          if (result?.success) {
            console.log("[webhook/mercadopago] Subscription synced successfully", {
              preapproval_id: body?.data?.id ?? body?.id,
              user_is_pro: result?.user_is_pro,
            });
          }
          res.status(200).json({ received: true });
        })
        .catch((error) => {
          console.error("[webhook/mercadopago] Error processing webhook:", error?.message ?? error);
          res.status(500).json({ received: false, error: "processing_failed" });
        });
    },
    refreshSubscriptionStatus(req: Request, res: Response) {
      const auth = (req as any).auth;
      if (!auth?.id) {
        return ErrorResponse(res, new Error("No autorizado") as any, 401);
      }
      const body = (req.body || {}) as { preapproval_id?: string };
      const preapproval_id = typeof body.preapproval_id === "string"
        ? body.preapproval_id.trim() || undefined
        : undefined;
      refreshSubscriptionStatus
        .execute({ userId: auth.id, preapproval_id })
        .then((result) => {
          if (result.success) {
            SuccessResponse(res, 200, "Estado actualizado", result);
          } else {
            ErrorResponse(res, new Error(result.message ?? "Error al sincronizar") as any, 400);
          }
        })
        .catch((error) => {
          errorResponses[error?.name] ? errorResponses[error.name](res, error) : ErrorResponse(res, error, 500);
        });
    },
    cancelUserSubscription(req: Request, res: Response) {
      const auth = (req as any).auth;
      if (!auth?.id) {
        return ErrorResponse(res, new Error("No hay token en la petición") as any, 401);
      }
      cancelSubscription
        .execute(String(auth.id))
        .then((result) => {
          SuccessResponse(res, 200, "Suscripción cancelada", result);
        })
        .catch((error: Error) => {
          if (error instanceof NoActiveSubscriptionToCancelError) {
            return ErrorResponse(res, error, 400);
          }
          if (error instanceof AppleSubscriptionManageInSettingsError) {
            return ErrorResponse(res, error, 409);
          }
          if (error.name === "MercadoPagoPreapprovalNotFoundError") {
            return ErrorResponse(res, error, 404);
          }
          if (error.name === "MercadoPagoCancelError") {
            return ErrorResponse(res, error, 502);
          }
          errorResponses[error?.name]
            ? errorResponses[error.name](res, error)
            : ErrorResponse(res, error, 500);
        });
    },
    verifyAppleSubscription(req: Request, res: Response) {
      const auth = (req as any).auth;
      if (!auth?.id) {
        return ErrorResponse(res, new Error("No hay token en la petición") as any, 401);
      }
      const body = (req.body || {}) as {
        transactionId?: string;
        originalTransactionId?: string;
        productId?: string;
        signedTransactionInfo?: string;
        environment?: string;
      };
      verifyAppleSubscription
        .execute({
          userId: String(auth.id),
          transactionId: String(body.transactionId ?? "").trim(),
          originalTransactionId: String(body.originalTransactionId ?? "").trim(),
          productId: String(body.productId ?? "").trim(),
          signedTransactionInfo: String(body.signedTransactionInfo ?? "").trim(),
          environment: body.environment ?? null,
        })
        .then((result) => {
          SuccessResponse(res, 200, "Suscripción verificada", result);
        })
        .catch((error: Error) => {
          respondAppleRejection(res, error, {
            endpoint: "verify",
            userId: auth.id,
            claimedEnvironment: body.environment,
          });
        });
    },
    restoreAppleSubscription(req: Request, res: Response) {
      const auth = (req as any).auth;
      if (!auth?.id) {
        return ErrorResponse(res, new Error("No hay token en la petición") as any, 401);
      }
      const body = (req.body || {}) as {
        transactions?: Array<{
          transactionId?: string;
          originalTransactionId?: string;
          productId?: string;
          signedTransactionInfo?: string;
          environment?: string;
        }>;
      };
      const transactions = Array.isArray(body.transactions)
        ? body.transactions
            .map((tx) => ({
              transactionId: String(tx.transactionId ?? "").trim(),
              originalTransactionId: String(tx.originalTransactionId ?? "").trim(),
              productId: String(tx.productId ?? "").trim(),
              signedTransactionInfo: String(tx.signedTransactionInfo ?? "").trim(),
              environment: tx.environment ?? null,
            }))
            .filter(
              (tx) =>
                tx.transactionId &&
                tx.originalTransactionId &&
                tx.productId &&
                tx.signedTransactionInfo,
            )
        : [];
      restoreAppleSubscription
        .execute({
          userId: String(auth.id),
          transactions,
        })
        .then((result) => {
          SuccessResponse(res, 200, "Restauración procesada", result);
        })
        .catch((error: Error) => {
          respondAppleRejection(res, error, {
            endpoint: "restore",
            userId: auth.id,
            claimedEnvironment: transactions[0]?.environment,
          });
        });
    },
    /**
     * App Store Server Notifications V2 (público, lo llama Apple). Respuesta mínima: el motivo
     * de un rechazo solo va al log.
     */
    appleNotifications(req: Request, res: Response) {
      if (!handleAppleNotification) {
        return res.status(503).json({ success: false });
      }
      const signedPayload = (req.body as any)?.signedPayload;
      handleAppleNotification
        .execute(signedPayload)
        .then((result) => {
          res.status(result.httpStatus).json({ success: result.httpStatus === 200 });
        })
        .catch((error: Error) => {
          console.error("[APPLE NOTIF] error inesperado", { errorName: error?.name ?? null });
          res.status(500).json({ success: false });
        });
    },
    async subscriptionSuccess(req: Request, res: Response) {
      const preapprovalId =
        (req.query?.preapproval_id as string)?.trim() ||
        (req.query?.id as string)?.trim();

      if (preapprovalId) {
        const syncPromise = syncSubscriptionByPreapprovalId.execute(preapprovalId);
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Sync timeout")), 5000)
        );
        await Promise.race([syncPromise, timeoutPromise]).catch((err) => {
          console.warn("[subscriptions/success] Sync failed:", err?.message ?? err);
        });
      }

      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.status(200).send(SUBSCRIPTION_SUCCESS_HTML);
    }
  }
}

