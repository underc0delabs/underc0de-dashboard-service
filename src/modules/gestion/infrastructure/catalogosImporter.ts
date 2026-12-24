import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { CATALOGO_IMPORTS, sameValue, type LegacyCatalogos } from "../core/catalogosImport.js";

/**
 * Institutos, tipos de donación, proveedores, speakers y merchandising (ver core/catalogosImport.ts).
 * Corre dentro de la transacción de legacyImporter.ts, después de staff (merchandising usa los
 * ids de staff ya importados).
 *
 * Para cada lista que trae el export: las filas importadas (legacyId) se crean o actualizan si
 * cambiaron, y las que gestión ya no tiene se borran. Si el export no trae la lista, esa tabla
 * no se toca (nunca se borra por omisión). Lo creado desde el panel (legacyId NULL) no se toca.
 */
export type CatalogoImportCount = { created: number; updated: number; deleted: number; total: number };
export type CatalogosImportSummary = Partial<Record<keyof LegacyCatalogos, CatalogoImportCount>>;

const select = async (sql: string, replacements: Record<string, unknown>, transaction: Transaction) =>
  sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT }) as Promise<any[]>;

const exec = async (sql: string, replacements: Record<string, unknown>, transaction: Transaction): Promise<number> => {
  const [, meta] = (await sequelize.query(sql, { replacements, transaction })) as unknown as [unknown, unknown];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

const q = (c: string) => `"${c}"`;

export const importCatalogos = async (data: LegacyCatalogos, t: Transaction): Promise<CatalogosImportSummary> => {
  const summary: CatalogosImportSummary = {};
  const staffMap = new Map<number, number>();
  for (const r of await select(`SELECT id, "legacyId" FROM "GestionStaff" WHERE "legacyId" IS NOT NULL`, {}, t)) {
    staffMap.set(Number(r.legacyId), Number(r.id));
  }
  const now = new Date();

  for (const spec of CATALOGO_IMPORTS) {
    const rows = data[spec.source];
    if (!Array.isArray(rows)) continue;
    const count: CatalogoImportCount = { created: 0, updated: 0, deleted: 0, total: 0 };
    const cols = spec.columns;
    const current = new Map<number, any>();
    for (const r of await select(
      `SELECT id, "legacyId", ${cols.map((c) => (c === "importe" ? `importe::text AS importe` : q(c))).join(", ")}
         FROM ${q(spec.table)} WHERE "legacyId" IS NOT NULL`,
      {},
      t,
    )) {
      current.set(Number(r.legacyId), r);
    }

    const seen: number[] = [];
    for (const legacy of rows) {
      const legacyId = Number(legacy.id);
      if (!Number.isSafeInteger(legacyId) || legacyId <= 0 || seen.includes(legacyId)) continue;
      seen.push(legacyId);
      const values = spec.map(legacy, { staffMap });
      const existing = current.get(legacyId);
      if (!existing) {
        await exec(
          `INSERT INTO ${q(spec.table)} (${cols.map(q).join(", ")}, "legacyId", "createdAt", "updatedAt")
           VALUES (${cols.map((c) => `:${c}`).join(", ")}, :legacyId, :now, :now)`,
          { ...values, legacyId, now },
          t,
        );
        count.created++;
      } else if (cols.some((c) => !sameValue(c, existing[c], values[c]))) {
        await exec(
          `UPDATE ${q(spec.table)} SET ${cols.map((c) => `${q(c)} = :${c}`).join(", ")}, "updatedAt" = :now WHERE id = :id`,
          { ...values, id: Number(existing.id), now },
          t,
        );
        count.updated++;
      }
    }
    count.deleted = await exec(
      `DELETE FROM ${q(spec.table)} WHERE "legacyId" IS NOT NULL ${seen.length ? `AND "legacyId" NOT IN (:ids)` : ""}`,
      { ids: seen },
      t,
    );
    count.total = Number((await select(`SELECT COUNT(*) AS n FROM ${q(spec.table)}`, {}, t))[0].n);
    summary[spec.source] = count;
  }
  return summary;
};
