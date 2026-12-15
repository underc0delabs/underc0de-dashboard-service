import { QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import type {
  AttemptRow,
  ChallengeRow,
  FlagData,
  HintUnlockRow,
  HistoryRow,
  IChallengeRepository,
  UnlockOutcome,
} from "../core/actions/challengeActions.js";
import type { PreparedChallenge } from "../core/domain/challengeBank.js";

/**
 * SQL crudo con parámetros, compatible con Postgres 9.2 (prod): sin ON CONFLICT, FILTER,
 * LATERAL ni jsonb. La idempotencia sale de INSERT ... WHERE NOT EXISTS + índices únicos;
 * si dos pedidos chocan, la violación de unicidad (23505) se toma como "ya existía".
 *
 * Ninguna consulta de lectura para la API trae "flagHash": solo findFlagData.
 */

const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}) =>
  sequelize.query(sql, { type: QueryTypes.SELECT, replacements }) as Promise<T[]>;

const isUniqueViolation = (error: unknown): boolean => {
  const err = error as { name?: string; original?: { code?: string }; parent?: { code?: string } };
  return (
    err?.name === "SequelizeUniqueConstraintError" ||
    err?.original?.code === "23505" ||
    err?.parent?.code === "23505"
  );
};

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const toDay = (value: unknown): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? "").slice(0, 10);

const CHALLENGE_COLUMNS = `c.id, c.slug, c.title, c.statement, c.category, c.difficulty, c.hint, c.hint2, c.explanation`;

const toChallenge = (row: any): ChallengeRow => ({
  id: num(row.id),
  slug: String(row.slug),
  title: String(row.title),
  statement: String(row.statement),
  category: String(row.category),
  difficulty: String(row.difficulty),
  hint: row.hint == null ? null : String(row.hint),
  hint2: row.hint2 == null ? null : String(row.hint2),
  explanation: String(row.explanation),
});

const toAttempt = (row: any): AttemptRow => ({
  id: num(row.id),
  challengeId: num(row.challengeId),
  attempts: num(row.attempts),
  correct: row.correct === true,
  solvedAt: row.solvedAt ? new Date(row.solvedAt) : null,
});

const ATTEMPT_COLUMNS = `id, "challengeId", attempts, correct, "solvedAt"`;

export const ChallengeRepository = (): IChallengeRepository => {
  const findUserDay = async (userId: number, day: string) => {
    const rows = await select(
      `SELECT ${ATTEMPT_COLUMNS} FROM "ChallengeAttempts"
        WHERE "userId" = :userId AND "day" = CAST(:day AS date) LIMIT 1`,
      { userId, day },
    );
    return rows[0] ? toAttempt(rows[0]) : null;
  };

  return {
    async findScheduled(day) {
      const rows = await select(
        `SELECT ${CHALLENGE_COLUMNS}
           FROM "ChallengeSchedule" s JOIN "Challenges" c ON c.id = s."challengeId"
          WHERE s."day" = CAST(:day AS date) LIMIT 1`,
        { day },
      );
      return rows[0] ? toChallenge(rows[0]) : null;
    },

    async listScheduleCandidates() {
      const rows = await select<{ id: unknown; rotationOrder: unknown }>(
        `SELECT id, "rotationOrder" FROM "Challenges" WHERE active = true ORDER BY "rotationOrder", id`,
      );
      return rows.map((r) => ({ id: num(r.id), rotationOrder: num(r.rotationOrder) }));
    },

    async lastUsedDays() {
      const rows = await select<{ challengeId: unknown; day: unknown }>(
        `SELECT "challengeId", MAX("day") AS day FROM "ChallengeSchedule" GROUP BY "challengeId"`,
      );
      return new Map(rows.map((r) => [num(r.challengeId), toDay(r.day)]));
    },

    async previousScheduledId(day) {
      const rows = await select<{ challengeId: unknown }>(
        `SELECT "challengeId" FROM "ChallengeSchedule"
          WHERE "day" < CAST(:day AS date) ORDER BY "day" DESC LIMIT 1`,
        { day },
      );
      return rows[0] ? num(rows[0].challengeId) : null;
    },

    async insertSchedule(day, challengeId) {
      try {
        await sequelize.query(
          `INSERT INTO "ChallengeSchedule" ("day", "challengeId", "createdAt")
           SELECT CAST(:day AS date), CAST(:challengeId AS integer), now()
            WHERE NOT EXISTS (SELECT 1 FROM "ChallengeSchedule" WHERE "day" = CAST(:day AS date))`,
          { replacements: { day, challengeId } },
        );
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    },

    async findFlagData(challengeId) {
      const rows = await select<{ flagHash: unknown; caseInsensitive: unknown }>(
        `SELECT "flagHash", "caseInsensitive" FROM "Challenges" WHERE id = :challengeId LIMIT 1`,
        { challengeId },
      );
      const row = rows[0];
      return row ? ({ flagHash: String(row.flagHash), caseInsensitive: row.caseInsensitive === true } as FlagData) : null;
    },

    findUserDay,

    async reserveAttempt(userId, challengeId, day, max) {
      try {
        await sequelize.query(
          `INSERT INTO "ChallengeAttempts"
             ("userId", "challengeId", "day", attempts, correct, "createdAt", "updatedAt")
           SELECT CAST(:userId AS integer), CAST(:challengeId AS integer), CAST(:day AS date),
                  0, false, now(), now()
            WHERE NOT EXISTS (
              SELECT 1 FROM "ChallengeAttempts" WHERE "userId" = :userId AND "day" = CAST(:day AS date)
            )`,
          { replacements: { userId, challengeId, day } },
        );
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
      // El UPDATE toma el lock de la fila: dos intentos a la vez no pueden pasar el máximo.
      const [updated] = (await sequelize.query(
        `UPDATE "ChallengeAttempts"
            SET attempts = attempts + 1, "lastAttemptAt" = now(), "updatedAt" = now()
          WHERE "userId" = :userId AND "day" = CAST(:day AS date)
            AND "challengeId" = :challengeId AND correct = false AND attempts < :max
          RETURNING ${ATTEMPT_COLUMNS}`,
        { replacements: { userId, challengeId, day, max } },
      )) as [any[], unknown];
      if (Array.isArray(updated) && updated[0]) return { reserved: true, row: toAttempt(updated[0]) };
      const row = await findUserDay(userId, day);
      return {
        reserved: false,
        row: row ?? { id: 0, challengeId, attempts: max, correct: false, solvedAt: null },
      };
    },

    async markSolved(attemptId, at) {
      const [rows] = (await sequelize.query(
        `UPDATE "ChallengeAttempts" SET correct = true, "solvedAt" = :at, "updatedAt" = now()
          WHERE id = :attemptId AND correct = false
          RETURNING id`,
        { replacements: { attemptId, at } },
      )) as [unknown[], unknown];
      return Array.isArray(rows) && rows.length > 0;
    },

    async solvedBefore(userId, challengeId, beforeDay) {
      const rows = await select(
        `SELECT 1 AS x FROM "ChallengeAttempts"
          WHERE "userId" = :userId AND "challengeId" = :challengeId AND correct = true
            AND "day" < CAST(:beforeDay AS date) LIMIT 1`,
        { userId, challengeId, beforeDay },
      );
      return rows.length > 0;
    },

    async countSolved(day) {
      const rows = await select<{ n: unknown }>(
        `SELECT COUNT(*) AS n FROM "ChallengeAttempts" WHERE "day" = CAST(:day AS date) AND correct = true`,
        { day },
      );
      return num(rows[0]?.n);
    },

    async userHistory(userId, fromDay, toDay_) {
      const rows = await select(
        `SELECT s."day" AS day, c.id AS "challengeId", c.slug, c.title, c.category, c.difficulty,
                c.explanation, COALESCE(a.attempts, 0) AS attempts,
                COALESCE(a.correct, false) AS correct, a."solvedAt"
           FROM "ChallengeSchedule" s
           JOIN "Challenges" c ON c.id = s."challengeId"
           LEFT JOIN "ChallengeAttempts" a
             ON a."day" = s."day" AND a."userId" = :userId
          WHERE s."day" >= CAST(:fromDay AS date) AND s."day" <= CAST(:toDay AS date)
          ORDER BY s."day" DESC`,
        { userId, fromDay, toDay: toDay_ },
      );
      return rows.map(
        (r: any): HistoryRow => ({
          day: toDay(r.day),
          challengeId: num(r.challengeId),
          slug: String(r.slug),
          title: String(r.title),
          category: String(r.category),
          difficulty: String(r.difficulty),
          explanation: String(r.explanation),
          attempts: num(r.attempts),
          correct: r.correct === true,
          solvedAt: r.solvedAt ? new Date(r.solvedAt) : null,
        }),
      );
    },

    async listHintUnlocks(userId, day) {
      const rows = await select<{ hintIndex: unknown; cost: unknown }>(
        `SELECT "hintIndex", cost FROM "ChallengeHintUnlocks"
          WHERE "userId" = :userId AND "day" = CAST(:day AS date) ORDER BY "hintIndex"`,
        { userId, day },
      );
      return rows.map((r): HintUnlockRow => ({ hintIndex: num(r.hintIndex), cost: num(r.cost) }));
    },

    async unlockHint({ userId, challengeId, day, hintIndex, cost }): Promise<UnlockOutcome> {
      const replacements = { userId, challengeId, day, hintIndex, cost, previous: hintIndex - 1 };
      try {
        return await sequelize.transaction(async (transaction) => {
          // Un solo INSERT condicional: no cobra si ya estaba, si falta la anterior o si ya
          // lo resolvió. Dos pedidos a la vez: el índice único deja pasar a uno solo.
          const [inserted] = (await sequelize.query(
            `INSERT INTO "ChallengeHintUnlocks" ("userId", "challengeId", "day", "hintIndex", cost, "createdAt")
             SELECT CAST(:userId AS integer), CAST(:challengeId AS integer), CAST(:day AS date),
                    CAST(:hintIndex AS integer), CAST(:cost AS integer), now()
              WHERE NOT EXISTS (
                      SELECT 1 FROM "ChallengeHintUnlocks"
                       WHERE "userId" = :userId AND "day" = CAST(:day AS date) AND "hintIndex" = :hintIndex)
                AND (:previous < 1 OR EXISTS (
                      SELECT 1 FROM "ChallengeHintUnlocks"
                       WHERE "userId" = :userId AND "day" = CAST(:day AS date) AND "hintIndex" = :previous))
                AND NOT EXISTS (
                      SELECT 1 FROM "ChallengeAttempts"
                       WHERE "userId" = :userId AND "day" = CAST(:day AS date) AND correct = true)
             RETURNING id`,
            { replacements, transaction },
          )) as [unknown[], unknown];
          if (Array.isArray(inserted) && inserted.length > 0) return "unlocked";
          const [state] = await select<{ has: unknown; prev: unknown; solved: unknown }>(
            `SELECT
               (SELECT COUNT(*) FROM "ChallengeHintUnlocks"
                 WHERE "userId" = :userId AND "day" = CAST(:day AS date) AND "hintIndex" = :hintIndex) AS has,
               (SELECT COUNT(*) FROM "ChallengeHintUnlocks"
                 WHERE "userId" = :userId AND "day" = CAST(:day AS date) AND "hintIndex" = :previous) AS prev,
               (SELECT COUNT(*) FROM "ChallengeAttempts"
                 WHERE "userId" = :userId AND "day" = CAST(:day AS date) AND correct = true) AS solved`,
            replacements,
          );
          if (num(state?.has) > 0) return "already";
          if (num(state?.solved) > 0) return "solved";
          return "needsPrevious";
        });
      } catch (error) {
        if (isUniqueViolation(error)) return "already";
        throw error;
      }
    },

    async isActiveUser(userId) {
      const rows = await select<{ status: unknown }>(
        `SELECT status FROM "Users" WHERE id = :userId LIMIT 1`,
        { userId },
      );
      return rows.length > 0 && rows[0].status !== false;
    },
  };
};

/** Alta o actualización del banco por slug (lo usa el seed). Devuelve cuántos creó y actualizó. */
export const upsertChallenges = async (
  bank: PreparedChallenge[],
): Promise<{ created: number; updated: number }> => {
  let created = 0;
  let updated = 0;
  await sequelize.transaction(async (transaction) => {
    for (const c of bank) {
      const replacements = { ...c, hint: c.hint ?? null, hint2: c.hint2 ?? null };
      const [rows] = (await sequelize.query(
        `UPDATE "Challenges"
            SET title = :title, statement = :statement, category = :category,
                difficulty = :difficulty, hint = :hint, hint2 = :hint2, explanation = :explanation,
                "flagHash" = :flagHash, "caseInsensitive" = :caseInsensitive,
                active = :active, "rotationOrder" = :rotationOrder, "updatedAt" = now()
          WHERE slug = :slug
          RETURNING id`,
        { replacements, transaction },
      )) as [unknown[], unknown];
      if (Array.isArray(rows) && rows.length > 0) {
        updated += 1;
        continue;
      }
      await sequelize.query(
        `INSERT INTO "Challenges"
           (slug, title, statement, category, difficulty, hint, hint2, explanation, "flagHash",
            "caseInsensitive", active, "rotationOrder", "createdAt", "updatedAt")
         VALUES (:slug, :title, :statement, :category, :difficulty, :hint, :hint2, :explanation,
                 :flagHash, :caseInsensitive, :active, :rotationOrder, now(), now())`,
        { replacements, transaction },
      );
      created += 1;
    }
  });
  return { created, updated };
};
