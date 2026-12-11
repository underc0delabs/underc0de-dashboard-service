import type { INotificationDispatcher } from "../../notifications/core/NotificationDispatcher.js";
import {
  PRO_CHECKOUT_REMINDER_MESSAGE,
  REMINDER_COOLDOWN_MS,
  REMINDER_HARD_CAP,
  REMINDER_MAX_AGE_MS,
  selectReminderCandidates,
  type CandidateSelection,
  type PendingCheckoutRow,
  type ReminderUserInfo,
} from "./candidates.js";

export type ReminderOutcome = "sent" | "inbox_only" | "failed" | "skipped";

/** Lecturas y escrituras del recordatorio (implementación SQL en infrastructure/). */
export interface ProCheckoutReminderStore {
  /** Checkouts PENDING de MP (con usuario) creados desde `since`. */
  listPendingCheckouts(since: Date): Promise<PendingCheckoutRow[]>;
  /** Último recordatorio de cada usuario. */
  lastReminderAt(userIds: number[]): Promise<Map<number, Date>>;
  /** Estado de cada usuario según la regla central de PRO, token y preferencias. */
  loadUsers(userIds: number[]): Promise<Map<number, ReminderUserInfo>>;
  /**
   * Reserva el envío (fila en ProCheckoutReminders) antes de mandar. Devuelve el id de la fila,
   * o null si ese checkout ya se recordó o el usuario recibió uno en el período de espera
   * (otra corrida u otro proceso se adelantó): en ese caso no se envía.
   */
  claim(userId: number, planId: number, now: Date, cooldownSince: Date): Promise<number | null>;
  finish(reminderId: number, outcome: ReminderOutcome, campaignId: number | null): Promise<void>;
  /** Recordatorios enviados en los últimos `days` días y cuántos pagaron PRO después. */
  conversion(days: number): Promise<{ reminded: number; converted: number }>;
}

export type ReminderRunResult = {
  dryRun: boolean;
  eligible: number;
  candidates: number;
  sent: number;
  inboxOnly: number;
  failed: number;
  alreadyClaimed: number;
  skipped: CandidateSelection["skipped"];
  cap: number;
  conversion90d?: { reminded: number; converted: number };
};

export const RunProCheckoutReminderAction = (
  store: ProCheckoutReminderStore,
  dispatcher: INotificationDispatcher,
  logger: Pick<Console, "info" | "warn" | "error"> = console
) => ({
  async execute(options: { dryRun?: boolean; now?: Date; maxSends?: number } = {}) {
    const now = options.now ?? new Date();
    const dryRun = options.dryRun === true;
    const cap = Math.max(
      0,
      Math.min(REMINDER_HARD_CAP, Math.floor(options.maxSends ?? REMINDER_HARD_CAP))
    );

    // Un poco más que la ventana para ver también reintentos recientes (<24 h).
    const pendings = await store.listPendingCheckouts(new Date(now.getTime() - REMINDER_MAX_AGE_MS - 60_000));
    const userIds = Array.from(new Set(pendings.map((p) => Number(p.userId))));
    const [users, lastReminderAt] = await Promise.all([
      store.loadUsers(userIds),
      store.lastReminderAt(userIds),
    ]);
    const selection = selectReminderCandidates({
      now,
      pendings,
      users,
      lastReminderAt,
      maxSends: cap,
    });

    const result: ReminderRunResult = {
      dryRun,
      eligible: selection.eligible,
      candidates: selection.candidates.length,
      sent: 0,
      inboxOnly: 0,
      failed: 0,
      alreadyClaimed: 0,
      skipped: selection.skipped,
      cap,
    };

    if (dryRun) {
      logger.info("[PRO REMINDER] dry-run", { eligible: result.eligible, candidates: result.candidates });
      return result;
    }

    const cooldownSince = new Date(now.getTime() - REMINDER_COOLDOWN_MS);
    let attempts = 0;
    for (const candidate of selection.candidates) {
      // Doble seguro del tope (además del slice de la selección).
      if (attempts >= cap) break;
      const reminderId = await store.claim(candidate.userId, candidate.planId, now, cooldownSince);
      if (reminderId == null) {
        result.alreadyClaimed++;
        continue;
      }
      attempts++;
      try {
        const dispatched = await dispatcher.dispatch({
          type: "pro_checkout_reminder",
          title: PRO_CHECKOUT_REMINDER_MESSAGE.title,
          body: PRO_CHECKOUT_REMINDER_MESSAGE.body,
          targetId: null,
          audience: { kind: "users", userIds: [candidate.userId] },
          data: { screen: "pro" },
          source: "auto",
          dedupeKey: `pro_checkout_reminder:${candidate.planId}`,
        });
        const outcome: ReminderOutcome =
          dispatched.skipped === "duplicate"
            ? "skipped"
            : dispatched.pushSentCount > 0
              ? "sent"
              : dispatched.recipientCount > 0
                ? "inbox_only"
                : dispatched.status === "no_recipients"
                  ? "skipped"
                  : "failed";
        if (outcome === "sent") result.sent++;
        else if (outcome === "inbox_only") result.inboxOnly++;
        else if (outcome === "failed") result.failed++;
        await store.finish(reminderId, outcome, dispatched.campaignId);
      } catch (error) {
        result.failed++;
        logger.error("[PRO REMINDER] falló el envío", {
          userId: candidate.userId,
          message: error instanceof Error ? error.message : String(error),
        });
        await store.finish(reminderId, "failed", null).catch(() => undefined);
      }
    }

    try {
      result.conversion90d = await store.conversion(90);
    } catch {
      // La métrica no debe romper la corrida.
    }

    logger.info("[PRO REMINDER] corrida terminada", {
      eligible: result.eligible,
      candidates: result.candidates,
      sent: result.sent,
      inboxOnly: result.inboxOnly,
      failed: result.failed,
      alreadyClaimed: result.alreadyClaimed,
      cap,
    });
    return result;
  },
});

export type IRunProCheckoutReminderAction = ReturnType<typeof RunProCheckoutReminderAction>;
