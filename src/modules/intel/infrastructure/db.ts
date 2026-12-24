import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";

/**
 * Consultas SQL de Intelligence (tablas intel_*, ver migración 20261224130000).
 * Reemplazos con nombre (:x) de Sequelize: nunca se arma SQL con datos del pedido.
 */
type Rep = Record<string, unknown>;

export const dbRows = async <T = any>(sql: string, replacements: Rep = {}, transaction?: Transaction): Promise<T[]> =>
  (await sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT })) as T[];

export const dbOne = async <T = any>(sql: string, replacements: Rep = {}, transaction?: Transaction): Promise<T | null> =>
  (await dbRows<T>(sql, replacements, transaction))[0] ?? null;

export const dbValue = async <T = any>(sql: string, replacements: Rep = {}, transaction?: Transaction): Promise<T | null> => {
  const row = await dbOne<Record<string, unknown>>(sql, replacements, transaction);
  return row ? (Object.values(row)[0] as T) : null;
};

/** UPDATE / DELETE / INSERT sin RETURNING: filas afectadas. */
export const dbExec = async (sql: string, replacements: Rep = {}, transaction?: Transaction): Promise<number> => {
  const [, meta] = (await sequelize.query(sql, { replacements, transaction })) as unknown as [unknown, unknown];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

/** INSERT … RETURNING id. */
export const dbInsertId = async (sql: string, replacements: Rep = {}, transaction?: Transaction): Promise<number> => {
  const [rows] = (await sequelize.query(`${sql} RETURNING id`, { replacements, transaction })) as unknown as [any[]];
  return Number(rows[0].id);
};

export const dbTransaction = <T>(fn: (t: Transaction) => Promise<T>): Promise<T> => sequelize.transaction(fn);
