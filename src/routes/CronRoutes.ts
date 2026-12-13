import axios from "axios";
import { Router, Request, Response } from "express";
import { DependencyManager } from "../dependencyManager.js";
import { IJwtValidator } from "../middlewares/JwtValidator/core/IJwtValidator.js";
import { requireCronOrAdmin } from "../middlewares/RequireCronOrAdmin.js";
import { ISubscriptionPlanRepository } from "../modules/subscriptionPlan/core/repository/ISubscriptionPlanRepository.js";
import { MercadoPagoSyncService } from "../services/mercadopagoService/core/service/mercadoPagoSyncService.js";
import { IPaymentRepository } from "../modules/payment/core/repository/IPaymentRepository.js";
import { IUserRepository } from "../modules/users/core/repository/IMongoUserRepository.js";
import { getSubscriptionPlanActions } from "../modules/subscriptionPlan/core/actions/actionsProvider.js";
import { IEnvironmentRepository } from "../modules/environments/core/repository/IEnvironmentRepository.js";
import { MercadoPagoGateway } from "../services/mercadopagoService/core/gateway/mercadoPagoGateway.js";
import { runRafflesSync } from "../jobs/runRafflesSync.js";
import { runGamificationBadgesSweep } from "../jobs/gamificationBadges.cron.js";
import { runAppleSubscriptionExpiry } from "../jobs/appleSubscriptionExpiry.cron.js";
import { runNotificationsScan } from "../jobs/notifications.cron.js";
import { runProCheckoutReminder } from "../jobs/proCheckoutReminder.cron.js";
import { runFriendBirthdayPushes } from "../jobs/friendBirthdays.cron.js";
import { runFeedUploadsCleanup } from "../jobs/feedUploadsCleanup.cron.js";
import { requireCronSecret } from "../middlewares/cronSecret.js";

type SyncStatus = "idle" | "running" | "completed" | "failed";

interface MercadoPagoSyncState {
  status: SyncStatus;
  startedAt?: string;
  finishedAt?: string;
  subscriptionsCreated?: number;
  subscriptionsUpdated?: number;
  paymentsSaved?: number;
  usersRevoked?: number;
  stalePlansCancelled?: number;
  subscriptionsFailed?: number;
  error?: string;
}

let mercadopagoSyncState: MercadoPagoSyncState = { status: "idle" };

export const CronRoutes = (dependencyManager: DependencyManager) => {
  const router = Router();
  const jwtValidator = dependencyManager.resolve(
    "jwtValidator"
  ) as IJwtValidator;
  const cronAuth = requireCronOrAdmin(jwtValidator);

  /** Debug: llama a MP preapproval/search y devuelve la respuesta cruda para diagnosticar 403 */
  router.get("/mercadopago-debug", cronAuth, async (_req: Request, res: Response) => {
    const token = process.env.MP_ACCESS_TOKEN;
    if (!token?.trim()) {
      return res.status(400).json({
        success: false,
        msg: "Falta MP_ACCESS_TOKEN en el entorno",
        result: null,
      });
    }
    try {
      const { data, status } = await axios.get(
        "https://api.mercadopago.com/preapproval/search",
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          params: { limit: 1, offset: 0 },
          timeout: 10000,
          validateStatus: () => true,
        }
      );
      const ok = status >= 200 && status < 300;
      return res.status(ok ? 200 : status).json({
        success: ok,
        msg: ok ? "MercadoPago respondió OK" : "MercadoPago devolvió error",
        result: {
          httpStatus: status,
          mpBody: data,
          hint:
            status === 403
              ? "403 = token sin permiso para este recurso, o suscripciones no habilitadas en la app de MP"
              : undefined,
        },
      });
    } catch (err) {
      const e = err as any;
      const status = e.response?.status ?? 500;
      const body = e.response?.data;
      return res.status(status).json({
        success: false,
        msg: e.message || "Error al llamar a MercadoPago",
        result: {
          httpStatus: status,
          mpBody: body,
          hint:
            status === 403
              ? "Revisá en el panel de MP: Credenciales de producción, permisos de la app (suscripciones), que el token sea de la misma app"
              : undefined,
        },
      });
    }
  });

  router.get("/mercadopago-sync/status", cronAuth, (_req: Request, res: Response) => {
    return res.status(200).json({
      status: 200,
      success: true,
      msg: "Estado del sync MercadoPago",
      result: mercadopagoSyncState,
    });
  });

  router.post("/mercadopago-sync", cronAuth, (req: Request, res: Response) => {
    const startedAt = new Date().toISOString();
    mercadopagoSyncState = { status: "running", startedAt };
    console.log("[MP SYNC] Iniciando sincronización en background...");

    const subscriptionPlanRepository = dependencyManager.resolve(
      "subscriptionPlanRepository",
    ) as ISubscriptionPlanRepository;
    const mercadoPagoSyncService = dependencyManager.resolve(
      "mercadoPagoSyncService",
    ) as MercadoPagoSyncService;
    const paymentRepository = dependencyManager.resolve(
      "paymentRepository",
    ) as IPaymentRepository;
    const userRepository = dependencyManager.resolve(
      "userRepository",
    ) as IUserRepository;
    const mercadoPagoGateway = dependencyManager.resolve(
      "mercadoPagoGateway",
    ) as MercadoPagoGateway;
    const environmentRepository = dependencyManager.resolve(
      "environmentRepository",
    ) as IEnvironmentRepository;

    const subscriptionPlanActions = getSubscriptionPlanActions(
      subscriptionPlanRepository,
      mercadoPagoSyncService,
      paymentRepository,
      userRepository,
      mercadoPagoGateway,
      environmentRepository,
    );

    res.status(202).json({
      status: 202,
      success: true,
      msg: "Sincronización iniciada. Se procesará en background.",
      result: { startedAt },
    });

    subscriptionPlanActions.syncMercadoPago
      .execute()
      .then((result: any) => {
        const finishedAt = new Date().toISOString();
        mercadopagoSyncState = {
          status: "completed",
          startedAt,
          finishedAt,
          subscriptionsCreated: result?.subscriptionsCreated ?? 0,
          subscriptionsUpdated: result?.subscriptionsUpdated ?? 0,
          paymentsSaved: result?.paymentsSaved ?? 0,
          usersRevoked: result?.usersRevoked ?? 0,
          stalePlansCancelled: result?.stalePlansCancelled ?? 0,
          subscriptionsFailed: result?.subscriptionsFailed ?? 0,
        };
        console.log("[MP SYNC] Sincronización completada.", {
          subscriptionsCreated: result?.subscriptionsCreated ?? 0,
          subscriptionsUpdated: result?.subscriptionsUpdated ?? 0,
          paymentsSaved: result?.paymentsSaved ?? 0,
          usersRevoked: result?.usersRevoked ?? 0,
          stalePlansCancelled: result?.stalePlansCancelled ?? 0,
          subscriptionsFailed: result?.subscriptionsFailed ?? 0,
          duration: `${((Date.now() - new Date(startedAt).getTime()) / 1000).toFixed(1)}s`,
        });
      })
      .catch((error: any) => {
        mercadopagoSyncState = {
          status: "failed",
          startedAt,
          finishedAt: new Date().toISOString(),
          error: error?.message ?? String(error),
        };
        console.error("[MP SYNC] Error en background:", error?.message ?? error);
        if (axios.isAxiosError(error) && error.response?.data) {
          console.error("[MP SYNC] MP response:", JSON.stringify(error.response.data).slice(0, 300));
        }
      });
  });

  /** Barrido manual de insignias (mismo trabajo que el cron opcional de gamificación). */
  router.post("/gamification-badges", cronAuth, async (_req: Request, res: Response) => {
    try {
      const result = await runGamificationBadgesSweep(dependencyManager);
      return res.status(200).json({
        status: 200,
        success: true,
        msg: "Evaluación de insignias completada",
        result: { ...result, finishedAt: new Date().toISOString() },
      });
    } catch (error) {
      console.error("[CRON] gamification-badges", error);
      return res.status(500).json({
        status: 500,
        success: false,
        msg: "Error evaluando insignias",
        result: null,
      });
    }
  });

  /** Vencimiento manual de suscripciones de Apple (mismo trabajo que el cron diario). */
  router.post("/apple-expiry", cronAuth, async (_req: Request, res: Response) => {
    try {
      const result = await runAppleSubscriptionExpiry(dependencyManager);
      return res.status(200).json({
        status: 200,
        success: true,
        msg: "Vencimiento de suscripciones de Apple completado",
        result: { ...result, finishedAt: new Date().toISOString() },
      });
    } catch (error) {
      console.error("[CRON] apple-expiry", error);
      return res.status(500).json({
        status: 500,
        success: false,
        msg: "Error venciendo suscripciones de Apple",
        result: null,
      });
    }
  });

  router.post("/raffles-sync", cronAuth, async (_req: Request, res: Response) => {
    try {
      const result = await runRafflesSync(dependencyManager);
      return res.status(200).json({
        status: 200,
        success: true,
        msg: "Sincronización de sorteos completada",
        result: {
          processed: result.processed,
          updated: result.updated,
          details: result.details,
          finishedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[RAFFLES SYNC] HTTP cron failed:", message);
      return res.status(500).json({
        status: 500,
        success: false,
        msg: message,
        result: null,
      });
    }
  });

  /** Corre a mano el job de avisos (raffle_closing / event_reminder). No duplica envíos. */
  router.post("/notifications-scan", cronAuth, async (_req: Request, res: Response) => {
    try {
      const result = await runNotificationsScan(dependencyManager);
      return res.status(200).json({
        status: 200,
        success: true,
        msg: "Avisos programados procesados",
        result: { ...result, finishedAt: new Date().toISOString() },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[NOTIFICATIONS JOB] HTTP cron failed:", message);
      return res.status(500).json({ status: 500, success: false, msg: message, result: null });
    }
  });

  /**
   * Recordatorio de checkout de PRO abandonado (mismo trabajo que el cron diario de las 19:00).
   * Solo con X-Cron-Secret. `?dryRun=1` devuelve solo conteos, sin enviar nada. La respuesta no
   * incluye ids ni datos de usuarios.
   */
  let proReminderRunning = false;
  let friendBirthdaysRunning = false;
  router.post("/pro-checkout-reminder", requireCronSecret, async (req: Request, res: Response) => {
    const dryRun = ["1", "true"].includes(String(req.query.dryRun ?? "").toLowerCase());
    if (proReminderRunning) {
      return res.status(409).json({ status: 409, success: false, msg: "Ya hay una corrida en curso", result: null });
    }
    proReminderRunning = true;
    try {
      const result = await runProCheckoutReminder(dependencyManager, { dryRun });
      return res.status(200).json({
        status: 200,
        success: true,
        msg: dryRun ? "Dry-run: no se envió nada" : "Recordatorios procesados",
        result: { ...result, finishedAt: new Date().toISOString() },
      });
    } catch (error) {
      console.error("[PRO REMINDER] HTTP cron failed:", error instanceof Error ? error.message : error);
      return res.status(500).json({ status: 500, success: false, msg: "Error procesando recordatorios", result: null });
    } finally {
      proReminderRunning = false;
    }
  });


  /** Cumpleaños de amigos. ?dryRun=1 devuelve a quién se avisaría (sin enviar ni registrar). */
  router.post("/friend-birthdays", requireCronSecret, async (req: Request, res: Response) => {
    const dryRun = ["1", "true"].includes(String(req.query.dryRun ?? "").toLowerCase());
    if (friendBirthdaysRunning) {
      return res.status(409).json({ status: 409, success: false, msg: "Ya hay una corrida en curso", result: null });
    }
    friendBirthdaysRunning = true;
    try {
      const result = await runFriendBirthdayPushes(dependencyManager, { dryRun });
      return res.status(200).json({
        status: 200,
        success: true,
        msg: dryRun ? "Dry-run: no se envió nada" : "Cumpleaños procesados",
        result: { ...result, finishedAt: new Date().toISOString() },
      });
    } catch (error) {
      console.error("[BIRTHDAY PUSH] HTTP cron failed:", error instanceof Error ? error.message : error);
      return res.status(500).json({ status: 500, success: false, msg: "Error procesando cumpleaños", result: null });
    } finally {
      friendBirthdaysRunning = false;
    }
  });

  /** Limpieza de imágenes del feed sin usar (mismo trabajo que el cron de cada hora). */
  router.post("/feed-uploads-cleanup", requireCronSecret, async (_req: Request, res: Response) => {
    try {
      const result = await runFeedUploadsCleanup();
      if (!result) {
        return res.status(409).json({ status: 409, success: false, msg: "Ya hay una corrida en curso", result: null });
      }
      return res.status(200).json({
        status: 200,
        success: true,
        msg: "Limpieza de imágenes del feed completada",
        result: { ...result, finishedAt: new Date().toISOString() },
      });
    } catch (error) {
      console.error("[FEED CLEANUP] HTTP cron failed:", error instanceof Error ? error.message : error);
      return res.status(500).json({ status: 500, success: false, msg: "Error limpiando imágenes", result: null });
    }
  });

  return router;
};
