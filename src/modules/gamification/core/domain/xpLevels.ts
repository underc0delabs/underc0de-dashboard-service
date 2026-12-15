import { LEADERBOARD_POINTS } from "./leaderboardPoints.js";

/**
 * Nivel único del miembro: XP de toda su historia con la misma tabla del ranking
 * mensual, así "subir de nivel" y "sumar puntos" son lo mismo. El foro pesa más que
 * todo lo demás (temas 40, respuestas 30).
 *
 * El histórico del foro sale del contador de mensajes del foro (sin tope diario: los
 * mensajes viejos ya pasaron por la moderación). El tope diario aplica al ranking.
 */
export interface LifetimeActivity {
  /** Mensajes totales en el foro (incluye los que abrieron tema). */
  forumPosts: number;
  /** Temas abiertos en el foro. */
  forumTopics: number;
  raffleEntries: number;
  connections: number;
  eventCheckins: number;
  badges: number;
  activeDays: number;
  /** Retos del día resueltos (distintos). */
  challengesSolved?: number;
  /** XP gastado en pistas del reto del día (se descuenta). */
  challengeHintXp?: number;
}

export interface XpBreakdown {
  forum: number;
  raffles: number;
  connections: number;
  events: number;
  badges: number;
  activeDays: number;
  challenges: number;
  /** XP gastado en pistas (positivo; ya está restado del total). */
  challengeHints: number;
  total: number;
}

export interface LevelDefinition {
  level: number;
  /** Clave estable (para traducir en la app). */
  key: string;
  /** Nombre en español (respaldo si la app no tiene la traducción). */
  name: string;
  minXp: number;
}

export const LEVELS: readonly LevelDefinition[] = [
  { level: 1, key: "script_kiddie", name: "Script Kiddie", minXp: 0 },
  { level: 2, key: "newbie", name: "Newbie", minXp: 150 },
  { level: 3, key: "apprentice", name: "Aprendiz", minXp: 500 },
  { level: 4, key: "explorer", name: "Explorer", minXp: 1_200 },
  { level: 5, key: "bug_hunter", name: "Bug Hunter", minXp: 2_500 },
  { level: 6, key: "pentester", name: "Pentester", minXp: 5_000 },
  { level: 7, key: "exploit_dev", name: "Exploit Dev", minXp: 10_000 },
  { level: 8, key: "red_teamer", name: "Red Teamer", minXp: 20_000 },
  { level: 9, key: "elite", name: "Elite", minXp: 40_000 },
  { level: 10, key: "legend", name: "Leyenda", minXp: 80_000 },
] as const;

export interface LevelInfo {
  level: number;
  key: string;
  name: string;
  xp: number;
  /** XP con la que se llegó a este nivel. */
  levelXp: number;
  /** XP del próximo nivel (null en el máximo). */
  nextLevelXp: number | null;
  /** 0–100: avance dentro del nivel actual. */
  progress: number;
}

const count = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

export const computeLifetimeXp = (activity: Partial<LifetimeActivity>): XpBreakdown => {
  const posts = count(activity.forumPosts);
  const topics = Math.min(count(activity.forumTopics), posts);
  const forum =
    topics * LEADERBOARD_POINTS.forumTopic + (posts - topics) * LEADERBOARD_POINTS.forumReply;
  const raffles = count(activity.raffleEntries) * LEADERBOARD_POINTS.raffleEntry;
  const connections = count(activity.connections) * LEADERBOARD_POINTS.connection;
  const events = count(activity.eventCheckins) * LEADERBOARD_POINTS.eventCheckin;
  const badges = count(activity.badges) * LEADERBOARD_POINTS.badge;
  const activeDays = count(activity.activeDays) * LEADERBOARD_POINTS.activeDay;
  const challenges = count(activity.challengesSolved) * LEADERBOARD_POINTS.challengeSolved;
  const challengeHints = count(activity.challengeHintXp);
  const gross = forum + raffles + connections + events + badges + activeDays + challenges;
  return {
    forum,
    raffles,
    connections,
    events,
    badges,
    activeDays,
    challenges,
    challengeHints,
    // Las pistas nunca dejan el XP en negativo.
    total: Math.max(0, gross - challengeHints),
  };
};

export const levelFromXp = (xpValue: unknown): LevelInfo => {
  const xp = count(xpValue);
  let index = 0;
  for (let i = 0; i < LEVELS.length; i++) {
    if (xp >= LEVELS[i].minXp) index = i;
  }
  const current = LEVELS[index];
  const next = LEVELS[index + 1] ?? null;
  const progress = next
    ? Math.min(100, Math.floor(((xp - current.minXp) * 100) / (next.minXp - current.minXp)))
    : 100;
  return {
    level: current.level,
    key: current.key,
    name: current.name,
    xp,
    levelXp: current.minXp,
    nextLevelXp: next ? next.minXp : null,
    progress,
  };
};
