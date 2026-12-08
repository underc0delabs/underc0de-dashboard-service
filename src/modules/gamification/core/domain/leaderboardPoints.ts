import { consecutiveRuns } from "./streaks.js";

/**
 * Puntos del ranking mensual. Todo se cuenta dentro del mes (hora de Argentina):
 * - raffleEntry: cada participación en un sorteo.
 * - connection: cada amistad aceptada (suman los dos usuarios).
 * - eventCheckin: cada evento presencial distinto con al menos un check-in.
 * - badge: cada insignia nueva obtenida en el mes.
 * - activeDay: cada día que abrió la app con sesión.
 * - streakWeekBonus: por cada 7 días seguidos dentro del mes (7, 14, 21, 28).
 */
export const LEADERBOARD_POINTS = {
  raffleEntry: 10,
  connection: 15,
  eventCheckin: 20,
  badge: 25,
  activeDay: 2,
  streakWeekBonus: 10,
} as const;

export const LEADERBOARD_TOP_SIZE = 50;

export interface MonthlyActivity {
  raffleEntries: number;
  connections: number;
  eventCheckins: number;
  badges: number;
  /** Días activos del mes ("YYYY-MM-DD"). */
  activeDays: string[];
}

export interface PointsBreakdown {
  raffles: number;
  connections: number;
  events: number;
  badges: number;
  activeDays: number;
  streakBonus: number;
  total: number;
}

const safeCount = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** Bono de racha: por cada tramo de días seguidos, 1 bono cada 7 días. */
export const streakBonusPoints = (activeDays: string[]): number =>
  consecutiveRuns(activeDays).reduce(
    (sum, run) => sum + Math.floor(run / 7) * LEADERBOARD_POINTS.streakWeekBonus,
    0,
  );

export const computeMonthlyPoints = (
  activity: Partial<MonthlyActivity>,
): PointsBreakdown => {
  const days = Array.from(new Set(activity.activeDays ?? []));
  const raffles = safeCount(activity.raffleEntries) * LEADERBOARD_POINTS.raffleEntry;
  const connections = safeCount(activity.connections) * LEADERBOARD_POINTS.connection;
  const events = safeCount(activity.eventCheckins) * LEADERBOARD_POINTS.eventCheckin;
  const badges = safeCount(activity.badges) * LEADERBOARD_POINTS.badge;
  const activeDays = days.length * LEADERBOARD_POINTS.activeDay;
  const streakBonus = streakBonusPoints(days);
  return {
    raffles,
    connections,
    events,
    badges,
    activeDays,
    streakBonus,
    total: raffles + connections + events + badges + activeDays + streakBonus,
  };
};

export interface ScoredUser {
  userId: number;
  username: string;
  points: number;
}

export interface RankedUser extends ScoredUser {
  /** Ranking "de competencia": empates comparten puesto (1, 1, 3). */
  position: number;
}

/**
 * Ordena por puntos (desc) y, en empate, por username para que el orden sea
 * estable entre consultas. Usuarios con 0 puntos no entran al ranking.
 */
export const rankUsers = (users: ScoredUser[]): RankedUser[] => {
  const sorted = users
    .filter((user) => user.points > 0)
    .sort(
      (a, b) =>
        b.points - a.points ||
        a.username.localeCompare(b.username, "es", { sensitivity: "base" }) ||
        a.userId - b.userId,
    );
  let position = 0;
  let previousPoints: number | null = null;
  return sorted.map((user, index) => {
    if (user.points !== previousPoints) {
      position = index + 1;
      previousPoints = user.points;
    }
    return { ...user, position };
  });
};

/**
 * Nivel 1–4 del foro, igual que la app (Home.getActivityDataSuccess):
 * porcentaje de actividad de los últimos 30 días contra 50 mensajes.
 */
export const forumLevelFromProgress = (progressPercent: unknown): number | null => {
  if (progressPercent == null || progressPercent === "") return null;
  const progress = Number(progressPercent);
  if (!Number.isFinite(progress)) return null;
  if (progress <= 25) return 1;
  if (progress <= 50) return 2;
  if (progress <= 75) return 3;
  return 4;
};
