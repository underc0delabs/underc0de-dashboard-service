import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { addDays, toArgentinaDay } from "../../../gamification/core/domain/argentinaDay.js";
import { LEADERBOARD_POINTS } from "../../../gamification/core/domain/leaderboardPoints.js";
import { FLAG_MAX_LENGTH, flagMatches } from "../domain/flag.js";
import { nextDayStartsAt, pickChallengeForDay, ScheduleCandidate } from "../domain/schedule.js";

/** Intentos por usuario por día (por reto: hay un reto por día). */
export const MAX_ATTEMPTS_PER_DAY = 10;
export const HISTORY_DAYS = 7;
const SOLVED_COUNT_TTL_MS = 30_000;
const TODAY_CACHE_TTL_MS = 60_000;

export interface ChallengeRow {
  id: number;
  slug: string;
  title: string;
  statement: string;
  category: string;
  difficulty: string;
  hint: string | null;
  explanation: string;
}

export interface FlagData {
  flagHash: string;
  caseInsensitive: boolean;
}

export interface AttemptRow {
  id: number;
  challengeId: number;
  attempts: number;
  correct: boolean;
  solvedAt: Date | null;
}

export interface ReserveResult {
  /** true si este intento entró dentro del máximo (ya quedó contado). */
  reserved: boolean;
  row: AttemptRow;
}

export interface HistoryRow {
  day: string;
  challengeId: number;
  slug: string;
  title: string;
  category: string;
  difficulty: string;
  explanation: string;
  attempts: number;
  correct: boolean;
  solvedAt: Date | null;
}

export interface IChallengeRepository {
  /** Reto programado para el día (sin flag). */
  findScheduled(day: string): Promise<ChallengeRow | null>;
  listScheduleCandidates(): Promise<ScheduleCandidate[]>;
  lastUsedDays(): Promise<Map<number, string>>;
  previousScheduledId(day: string): Promise<number | null>;
  /** Inserta si no existe (tolera la carrera con otro proceso). */
  insertSchedule(day: string, challengeId: number): Promise<void>;
  findFlagData(challengeId: number): Promise<FlagData | null>;
  findUserDay(userId: number, day: string): Promise<AttemptRow | null>;
  /**
   * Cuenta un intento de forma atómica: solo si no está resuelto y le quedan intentos.
   * Crea la fila del día si no existe.
   */
  reserveAttempt(userId: number, challengeId: number, day: string, max: number): Promise<ReserveResult>;
  /** Marca resuelto. true solo para el pedido que lo marcó (idempotente). */
  markSolved(attemptId: number, at: Date): Promise<boolean>;
  /** true si ya lo había resuelto otro día (el reto se repite al rotar el banco). */
  solvedBefore(userId: number, challengeId: number, beforeDay: string): Promise<boolean>;
  countSolved(day: string): Promise<number>;
  userHistory(userId: number, fromDay: string, toDay: string): Promise<HistoryRow[]>;
  isActiveUser(userId: number): Promise<boolean>;
}

export interface PublicChallengeView {
  slug: string;
  title: string;
  statement: string;
  category: string;
  difficulty: string;
}

export interface TodayResult {
  day: string;
  nextChallengeAt: string;
  challenge: PublicChallengeView & { hint: string | null };
  me: {
    solved: boolean;
    solvedAt: string | null;
    attemptsUsed: number;
    attemptsLeft: number;
    maxAttempts: number;
  };
  solvedCount: number;
  /** Solo si ya lo resolviste. */
  explanation: string | null;
  xpPerSolve: number;
}

export interface AttemptResult {
  correct: boolean;
  attemptsUsed: number;
  attemptsLeft: number;
  /** Solo si es correcto. */
  explanation?: string;
  /** XP que sumó este intento (0 si el reto ya lo habías resuelto otro día). */
  xpAwarded?: number;
  solvedCount?: number;
}

export interface HistoryEntry {
  day: string;
  slug: string;
  title: string;
  category: string;
  difficulty: string;
  played: boolean;
  solved: boolean;
  attemptsUsed: number;
  /** Días anteriores, o hoy si ya lo resolviste. */
  explanation: string | null;
}

export interface IChallengeActions {
  getToday(userId: number): Promise<TodayResult>;
  attempt(userId: number, rawFlag: unknown, clientDay?: unknown): Promise<AttemptResult>;
  history(userId: number): Promise<HistoryEntry[]>;
  getPublicToday(): Promise<{ day: string; challenge: PublicChallengeView; solvedCount: number }>;
}

export const challengeError = {
  invalidFlag: () =>
    new CodedError(
      ERROR_CODES.CHL_INVALID_FLAG,
      `Mandá el flag como texto (máx. ${FLAG_MAX_LENGTH} caracteres).`,
      400,
    ),
  noAttemptsLeft: () =>
    new CodedError(
      ERROR_CODES.CHL_NO_ATTEMPTS_LEFT,
      "Ya usaste todos los intentos de hoy. Mañana hay reto nuevo.",
      429,
    ),
  alreadySolved: () =>
    new CodedError(ERROR_CODES.CHL_ALREADY_SOLVED, "Ya resolviste el reto de hoy.", 409),
  dayChanged: () =>
    new CodedError(
      ERROR_CODES.CHL_DAY_CHANGED,
      "El reto cambió (empezó un día nuevo). Recargá para ver el de hoy.",
      409,
    ),
  notAvailable: () =>
    new CodedError(ERROR_CODES.CHL_NOT_AVAILABLE, "Todavía no hay retos cargados.", 404),
  notConfigured: () =>
    new CodedError(ERROR_CODES.CHL_NOT_CONFIGURED, "El reto del día no está disponible.", 503),
  userNotFound: () =>
    new CodedError(ERROR_CODES.USR_NOT_FOUND, "Usuario no encontrado.", 404, "UserNotExistException"),
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const getChallengeActions = (deps: {
  repository: IChallengeRepository;
  flagSecret: () => string | null;
  /** Jugar el reto cuenta como actividad del día (racha). Nunca debe romper el intento. */
  onPlayed?: (userId: number) => Promise<void> | void;
  now?: () => Date;
}): IChallengeActions => {
  const { repository } = deps;
  const now = deps.now ?? (() => new Date());
  const today = () => toArgentinaDay(now());

  let todayCache: { day: string; at: number; promise: Promise<ChallengeRow> } | null = null;
  const solvedCountCache = new Map<string, { at: number; value: number }>();

  const resolveDay = async (day: string): Promise<ChallengeRow> => {
    const existing = await repository.findScheduled(day);
    if (existing) return existing;
    const [candidates, lastUsed, previousId] = await Promise.all([
      repository.listScheduleCandidates(),
      repository.lastUsedDays(),
      repository.previousScheduledId(day),
    ]);
    const chosen = pickChallengeForDay({ candidates, lastUsed, previousId });
    if (chosen == null) throw challengeError.notAvailable();
    await repository.insertSchedule(day, chosen);
    // Si otro proceso programó el día a la vez, gana lo que quedó guardado.
    const saved = await repository.findScheduled(day);
    if (!saved) throw challengeError.notAvailable();
    return saved;
  };

  /** Reto de hoy, cacheado un minuto por proceso. */
  const todayChallenge = (day: string): Promise<ChallengeRow> => {
    const nowMs = Date.now();
    if (todayCache && todayCache.day === day && nowMs - todayCache.at < TODAY_CACHE_TTL_MS) {
      return todayCache.promise;
    }
    const promise = resolveDay(day);
    todayCache = { day, at: nowMs, promise };
    promise.catch(() => {
      if (todayCache?.promise === promise) todayCache = null;
    });
    return promise;
  };

  const solvedCount = async (day: string, fresh = false): Promise<number> => {
    const hit = solvedCountCache.get(day);
    if (!fresh && hit && Date.now() - hit.at < SOLVED_COUNT_TTL_MS) return hit.value;
    const value = await repository.countSolved(day);
    solvedCountCache.clear();
    solvedCountCache.set(day, { at: Date.now(), value });
    return value;
  };

  const requireUser = async (userId: number) => {
    if (!Number.isInteger(userId) || userId <= 0) throw challengeError.userNotFound();
    if (!(await repository.isActiveUser(userId))) throw challengeError.userNotFound();
  };

  const publicView = (c: ChallengeRow): PublicChallengeView => ({
    slug: c.slug,
    title: c.title,
    statement: c.statement,
    category: c.category,
    difficulty: c.difficulty,
  });

  const played = async (userId: number) => {
    if (!deps.onPlayed) return;
    try {
      await deps.onPlayed(userId);
    } catch {
      // La racha nunca rompe el intento.
    }
  };

  return {
    async getToday(userId) {
      await requireUser(userId);
      const day = today();
      const challenge = await todayChallenge(day);
      const [row, count] = await Promise.all([
        repository.findUserDay(userId, day),
        solvedCount(day),
      ]);
      const solved = Boolean(row?.correct && row.challengeId === challenge.id);
      const used = row && row.challengeId === challenge.id ? row.attempts : 0;
      return {
        day,
        nextChallengeAt: nextDayStartsAt(day).toISOString(),
        challenge: { ...publicView(challenge), hint: challenge.hint },
        me: {
          solved,
          solvedAt: solved && row?.solvedAt ? new Date(row.solvedAt).toISOString() : null,
          attemptsUsed: used,
          attemptsLeft: solved ? 0 : Math.max(0, MAX_ATTEMPTS_PER_DAY - used),
          maxAttempts: MAX_ATTEMPTS_PER_DAY,
        },
        solvedCount: count,
        explanation: solved ? challenge.explanation : null,
        xpPerSolve: LEADERBOARD_POINTS.challengeSolved,
      };
    },

    async attempt(userId, rawFlag, clientDay) {
      if (typeof rawFlag !== "string" || !rawFlag.trim() || rawFlag.length > FLAG_MAX_LENGTH) {
        throw challengeError.invalidFlag();
      }
      const secret = deps.flagSecret();
      if (!secret) throw challengeError.notConfigured();
      await requireUser(userId);
      const day = today();
      // La app manda el día que mostró: si ya cambió, no gastamos un intento en el reto nuevo.
      if (clientDay != null && (typeof clientDay !== "string" || !DAY.test(clientDay) || clientDay !== day)) {
        throw challengeError.dayChanged();
      }
      const challenge = await todayChallenge(day);
      const flag = await repository.findFlagData(challenge.id);
      if (!flag) throw challengeError.notAvailable();

      const { reserved, row } = await repository.reserveAttempt(
        userId,
        challenge.id,
        day,
        MAX_ATTEMPTS_PER_DAY,
      );
      if (!reserved) {
        if (row.correct) throw challengeError.alreadySolved();
        throw challengeError.noAttemptsLeft();
      }
      // Intentar (bien o mal) ya cuenta como jugar hoy.
      await played(userId);

      const correct = flagMatches(secret, flag.flagHash, rawFlag, {
        caseInsensitive: flag.caseInsensitive,
      });
      const attemptsUsed = row.attempts;
      if (!correct) {
        return {
          correct: false,
          attemptsUsed,
          attemptsLeft: Math.max(0, MAX_ATTEMPTS_PER_DAY - attemptsUsed),
        };
      }

      const first = await repository.markSolved(row.id, now());
      if (!first) throw challengeError.alreadySolved();
      const repeated = await repository.solvedBefore(userId, challenge.id, day);
      return {
        correct: true,
        attemptsUsed,
        attemptsLeft: 0,
        explanation: challenge.explanation,
        xpAwarded: repeated ? 0 : LEADERBOARD_POINTS.challengeSolved,
        solvedCount: await solvedCount(day, true),
      };
    },

    async history(userId) {
      await requireUser(userId);
      const day = today();
      const rows = await repository.userHistory(userId, addDays(day, -(HISTORY_DAYS - 1)), day);
      return rows
        .filter((r) => r.day <= day)
        .sort((a, b) => (a.day < b.day ? 1 : -1))
        .map((r) => {
          const isToday = r.day === day;
          return {
            day: r.day,
            slug: r.slug,
            title: r.title,
            category: r.category,
            difficulty: r.difficulty,
            played: r.attempts > 0,
            solved: r.correct,
            attemptsUsed: r.attempts,
            explanation: !isToday || r.correct ? r.explanation : null,
          };
        });
    },

    async getPublicToday() {
      const day = today();
      const challenge = await todayChallenge(day);
      return { day, challenge: publicView(challenge), solvedCount: await solvedCount(day) };
    },
  };
};
