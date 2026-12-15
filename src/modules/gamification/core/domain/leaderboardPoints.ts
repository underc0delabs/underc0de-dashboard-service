import { consecutiveRuns } from "./streaks.js";

/**
 * Puntos del ranking mensual. Todo se cuenta dentro del mes (hora de Argentina).
 * El foro es el corazón de la comunidad: siempre suma más que cualquier otra acción
 * y desempata el ranking.
 * - forumTopic / forumReply: tema nuevo o respuesta en el foro (hasta FORUM_DAILY_CAP
 *   mensajes por día, para que no convenga hacer spam).
 * - raffleEntry: cada participación en un sorteo.
 * - connection: cada amistad aceptada (suman los dos usuarios).
 * - eventCheckin: cada evento presencial distinto con al menos un check-in.
 * - badge: cada insignia nueva obtenida en el mes.
 * - activeDay: cada día que abrió la app con sesión.
 * - streakWeekBonus: por cada 7 días seguidos dentro del mes (7, 14, 21, 28).
 * - challengeSolved: cada reto del día resuelto (uno por día; un reto que se repite al
 *   rotar el banco no vuelve a sumar). Igual para FREE y PRO.
 */
export const LEADERBOARD_POINTS = {
  forumTopic: 40,
  forumReply: 30,
  raffleEntry: 10,
  connection: 15,
  eventCheckin: 20,
  badge: 25,
  activeDay: 2,
  streakWeekBonus: 10,
  challengeSolved: 15,
} as const;

export const LEADERBOARD_TOP_SIZE = 50;

/** Mensajes del foro por día que suman puntos (el resto no suma). */
export const FORUM_DAILY_CAP = 10;

export interface ForumDayActivity {
  day: string;
  /** Temas abiertos ese día. */
  topics: number;
  /** Mensajes en total ese día (incluye los que abrieron tema). */
  messages: number;
}

export interface MonthlyActivity {
  raffleEntries: number;
  connections: number;
  eventCheckins: number;
  badges: number;
  /** Días activos del mes ("YYYY-MM-DD"). */
  activeDays: string[];
  /** Actividad del foro por día. */
  forumDays: ForumDayActivity[];
  /** Retos del día resueltos en el mes (distintos). */
  challengesSolved: number;
  /** XP gastado en pistas del reto en el mes (se descuenta). */
  challengeHintXp?: number;
}

export interface PointsBreakdown {
  forum: number;
  raffles: number;
  connections: number;
  events: number;
  badges: number;
  activeDays: number;
  streakBonus: number;
  challenges: number;
  /** Puntos gastados en pistas (positivo; ya está restado del total). */
  challengeHints: number;
  total: number;
}

const safeCount = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** Puntos del foro: por día cuentan hasta FORUM_DAILY_CAP mensajes, primero los temas. */
export const forumPoints = (days: ForumDayActivity[] | undefined): number => {
  const byDay = new Map<string, { topics: number; messages: number }>();
  for (const d of days ?? []) {
    if (!d || typeof d.day !== "string") continue;
    const prev = byDay.get(d.day) ?? { topics: 0, messages: 0 };
    byDay.set(d.day, {
      topics: prev.topics + safeCount(d.topics),
      messages: prev.messages + safeCount(d.messages),
    });
  }
  let total = 0;
  for (const { topics, messages } of byDay.values()) {
    const counted = Math.min(Math.max(messages, topics), FORUM_DAILY_CAP);
    const countedTopics = Math.min(topics, counted);
    total +=
      countedTopics * LEADERBOARD_POINTS.forumTopic +
      (counted - countedTopics) * LEADERBOARD_POINTS.forumReply;
  }
  return total;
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
  const forum = forumPoints(activity.forumDays);
  const raffles = safeCount(activity.raffleEntries) * LEADERBOARD_POINTS.raffleEntry;
  const connections = safeCount(activity.connections) * LEADERBOARD_POINTS.connection;
  const events = safeCount(activity.eventCheckins) * LEADERBOARD_POINTS.eventCheckin;
  const badges = safeCount(activity.badges) * LEADERBOARD_POINTS.badge;
  const activeDays = days.length * LEADERBOARD_POINTS.activeDay;
  const streakBonus = streakBonusPoints(days);
  const challenges = safeCount(activity.challengesSolved) * LEADERBOARD_POINTS.challengeSolved;
  const challengeHints = safeCount(activity.challengeHintXp);
  const gross = forum + raffles + connections + events + badges + activeDays + streakBonus + challenges;
  return {
    forum,
    raffles,
    connections,
    events,
    badges,
    activeDays,
    streakBonus,
    challenges,
    challengeHints,
    // Las pistas nunca dejan los puntos en negativo.
    total: Math.max(0, gross - challengeHints),
  };
};

export interface ScoredUser {
  userId: number;
  username: string;
  points: number;
  /** Puntos del foro: desempatan (el foro tiene prioridad). */
  forumPoints?: number;
}

export interface RankedUser extends ScoredUser {
  /** Ranking "de competencia": empates comparten puesto (1, 1, 3). */
  position: number;
}

/**
 * Ordena por puntos (desc); en empate gana quien tiene más puntos del foro y después
 * por username para que el orden sea
 * estable entre consultas. Usuarios con 0 puntos no entran al ranking.
 */
export const rankUsers = (users: ScoredUser[]): RankedUser[] => {
  const sorted = users
    .filter((user) => user.points > 0)
    .sort(
      (a, b) =>
        b.points - a.points ||
        (b.forumPoints ?? 0) - (a.forumPoints ?? 0) ||
        a.username.localeCompare(b.username, "es", { sensitivity: "base" }) ||
        a.userId - b.userId,
    );
  let position = 0;
  let previousPoints: string | null = null;
  return sorted.map((user, index) => {
    const key = `${user.points}|${user.forumPoints ?? 0}`;
    if (key !== previousPoints) {
      position = index + 1;
      previousPoints = key;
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
