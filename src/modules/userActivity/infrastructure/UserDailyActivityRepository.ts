import { QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";

/**
 * Upsert idempotente de (userId, date) en "UserDailyActivity".
 * Compatible con Postgres 9.2 (sin ON CONFLICT): INSERT ... WHERE NOT EXISTS y, si dos
 * procesos insertan a la vez, la violación de PK (23505) se ignora.
 */
export const insertDailyActivity = async (userId: number, date: string): Promise<void> => {
  try {
    await sequelize.query(
      `INSERT INTO "UserDailyActivity" ("userId", "date", "createdAt")
       SELECT :userId, CAST(:date AS date), now()
       WHERE NOT EXISTS (
         SELECT 1 FROM "UserDailyActivity" WHERE "userId" = :userId AND "date" = CAST(:date AS date)
       )`,
      { replacements: { userId, date }, type: QueryTypes.INSERT }
    );
  } catch (error: any) {
    const code = error?.original?.code ?? error?.parent?.code ?? error?.code;
    if (code === "23505") return; // ya existía: carrera entre requests/procesos
    throw error;
  }
};
