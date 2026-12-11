import {
  isAllowedByPreferences,
  type NotificationPreferences,
} from "../../notifications/core/notificationTypes.js";
import { planKindGivesPro } from "../../subscriptionPlan/core/domain/mpPlanKind.js";

/**
 * Recordatorio de checkout de PRO abandonado: reglas de selección (puras, testeables).
 *
 * Candidato = usuario activo, con token push, que no es PRO (regla central resolveUserVip:
 * grants internos, Apple, MP que no sea Empresa Amiga, cancelada en período), cuyo checkout
 * PENDING de MP más reciente se creó hace entre 24 h y 7 días, que no apagó la categoría
 * "beneficios" y que no recibió este recordatorio en los últimos 30 días.
 */

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const REMINDER_MIN_AGE_MS = 24 * HOUR_MS;
export const REMINDER_MAX_AGE_MS = 7 * DAY_MS;
export const REMINDER_COOLDOWN_MS = 30 * DAY_MS;
/** Tope duro de envíos por corrida (protege contra un push masivo por error). */
export const REMINDER_HARD_CAP = 200;

export type PendingCheckoutRow = {
  userId: number;
  planId: number;
  createdAt: Date | string;
  planKind?: string | null;
};

export type ReminderUserInfo = {
  /** Users.status (cuenta activa). */
  active: boolean;
  /** PRO según la regla central (vip de mapUserWithSubscriptionInfo / resolveUserVip). */
  vip: boolean;
  hasPushToken: boolean;
  preferences: Partial<NotificationPreferences> | null;
};

export type SkipReason =
  | "recent_checkout"
  | "too_old"
  | "not_pro_plan"
  | "unknown_user"
  | "inactive_user"
  | "already_pro"
  | "no_push_token"
  | "opted_out"
  | "cooldown"
  | "over_cap";

export type ReminderCandidate = { userId: number; planId: number; checkoutCreatedAt: Date };

export type CandidateSelection = {
  candidates: ReminderCandidate[];
  /** Elegibles antes de aplicar el tope. */
  eligible: number;
  skipped: Partial<Record<SkipReason, number>>;
};

const time = (d: Date | string) => new Date(d).getTime();

/** Checkout PENDING más reciente de cada usuario (por fecha y, a igual fecha, por id). */
export const latestPendingByUser = (
  rows: PendingCheckoutRow[]
): Map<number, PendingCheckoutRow> => {
  const out = new Map<number, PendingCheckoutRow>();
  for (const row of rows) {
    const userId = Number(row.userId);
    if (!Number.isInteger(userId) || userId <= 0) continue;
    const prev = out.get(userId);
    if (
      !prev ||
      time(row.createdAt) > time(prev.createdAt) ||
      (time(row.createdAt) === time(prev.createdAt) && Number(row.planId) > Number(prev.planId))
    ) {
      out.set(userId, row);
    }
  }
  return out;
};

export const selectReminderCandidates = (input: {
  now: Date;
  pendings: PendingCheckoutRow[];
  users: Map<number, ReminderUserInfo>;
  lastReminderAt: Map<number, Date | string>;
  maxSends?: number;
}): CandidateSelection => {
  const now = input.now.getTime();
  const cap = Math.max(
    0,
    Math.min(REMINDER_HARD_CAP, Math.floor(input.maxSends ?? REMINDER_HARD_CAP))
  );
  const skipped: Partial<Record<SkipReason, number>> = {};
  const skip = (reason: SkipReason) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };

  const eligible: ReminderCandidate[] = [];
  for (const [userId, pending] of latestPendingByUser(input.pendings)) {
    const age = now - time(pending.createdAt);
    // Volvió a abrir el checkout hace poco: está en eso, no se lo molesta.
    if (!(age >= REMINDER_MIN_AGE_MS)) {
      skip("recent_checkout");
      continue;
    }
    if (age > REMINDER_MAX_AGE_MS) {
      skip("too_old");
      continue;
    }
    if (!planKindGivesPro(pending.planKind)) {
      skip("not_pro_plan");
      continue;
    }
    const user = input.users.get(userId);
    if (!user) {
      skip("unknown_user");
      continue;
    }
    if (!user.active) {
      skip("inactive_user");
      continue;
    }
    if (user.vip) {
      skip("already_pro");
      continue;
    }
    if (!user.hasPushToken) {
      skip("no_push_token");
      continue;
    }
    if (!isAllowedByPreferences("pro_checkout_reminder", user.preferences)) {
      skip("opted_out");
      continue;
    }
    const last = input.lastReminderAt.get(userId);
    if (last != null && now - time(last) < REMINDER_COOLDOWN_MS) {
      skip("cooldown");
      continue;
    }
    eligible.push({
      userId,
      planId: Number(pending.planId),
      checkoutCreatedAt: new Date(pending.createdAt),
    });
  }

  // Más viejos primero: si hay tope, se recuerda antes a quien está por salir de la ventana.
  eligible.sort(
    (a, b) => a.checkoutCreatedAt.getTime() - b.checkoutCreatedAt.getTime() || a.userId - b.userId
  );
  const candidates = eligible.slice(0, cap);
  if (eligible.length > candidates.length) {
    skipped.over_cap = eligible.length - candidates.length;
  }
  return { candidates, eligible: eligible.length, skipped };
};

/** Texto del push (rioplatense, corto, sin presión). */
export const PRO_CHECKOUT_REMINDER_MESSAGE = {
  title: "Tu PRO quedó a mitad de camino",
  body: "Si todavía te interesa, podés terminar la suscripción desde la app cuando quieras.",
} as const;
