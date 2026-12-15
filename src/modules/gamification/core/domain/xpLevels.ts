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

/**
 * Umbrales de XP (2026-12-15, más exigentes: llenar la barra de cada nivel cuesta más,
 * sobre todo en los niveles medios y altos). Los de antes están en LEGACY_LEVEL_MIN_XP:
 * quien ya había llegado a un nivel con esa tabla lo conserva (ver UserLevelFloors).
 */
export const LEVELS: readonly LevelDefinition[] = [
  { level: 1, key: "script_kiddie", name: "Script Kiddie", minXp: 0 },
  { level: 2, key: "newbie", name: "Newbie", minXp: 200 },
  { level: 3, key: "apprentice", name: "Aprendiz", minXp: 700 },
  { level: 4, key: "explorer", name: "Explorer", minXp: 1_800 },
  { level: 5, key: "bug_hunter", name: "Bug Hunter", minXp: 4_000 },
  { level: 6, key: "pentester", name: "Pentester", minXp: 8_500 },
  { level: 7, key: "exploit_dev", name: "Exploit Dev", minXp: 18_000 },
  { level: 8, key: "red_teamer", name: "Red Teamer", minXp: 36_000 },
  { level: 9, key: "elite", name: "Elite", minXp: 72_000 },
  { level: 10, key: "legend", name: "Leyenda", minXp: 150_000 },
] as const;

/** Umbrales anteriores (hasta 2026-12-15), solo para calcular el nivel ya alcanzado. */
export const LEGACY_LEVEL_MIN_XP: readonly number[] = [
  0, 150, 500, 1_200, 2_500, 5_000, 10_000, 20_000, 40_000, 80_000,
] as const;

/** Nivel (1–10) que daba la tabla anterior para ese XP. */
export const legacyLevelFromXp = (xpValue: unknown): number => {
  const xp = count(xpValue);
  let level = 1;
  for (let i = 0; i < LEGACY_LEVEL_MIN_XP.length; i++) {
    if (xp >= LEGACY_LEVEL_MIN_XP[i]) level = i + 1;
  }
  return level;
};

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

/**
 * Nivel para un XP. `floorLevel` es el nivel ya alcanzado con la tabla anterior: si es
 * mayor, se muestra ese nivel (nadie baja por el cambio de umbrales) con el avance en 0
 * hasta que el XP alcance el umbral nuevo.
 */
export const levelFromXp = (xpValue: unknown, floorLevel?: number | null): LevelInfo => {
  const xp = count(xpValue);
  let index = 0;
  for (let i = 0; i < LEVELS.length; i++) {
    if (xp >= LEVELS[i].minXp) index = i;
  }
  const floor = Math.min(LEVELS.length, count(floorLevel));
  if (floor - 1 > index) index = floor - 1;
  const current = LEVELS[index];
  const next = LEVELS[index + 1] ?? null;
  const progress = next
    ? Math.max(0, Math.min(100, Math.floor(((xp - current.minXp) * 100) / (next.minXp - current.minXp))))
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
