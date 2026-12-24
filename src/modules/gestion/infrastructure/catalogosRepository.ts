import { QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { likePattern } from "../core/domain/gestionInput.js";
import { productList } from "../core/domain/catalogosInput.js";
import { GestionForeignKeyError } from "../core/gestionService.js";
import type { Catalogo, CatalogoRow, ICatalogosRepository } from "../core/catalogosService.js";

/**
 * Consultas de los catálogos de gestión. Postgres 9.2: sin FILTER, LATERAL ni ON CONFLICT.
 * Altas y ediciones por SQL explícito con la lista cerrada de columnas de cada tabla (nada que
 * venga del body decide columnas). Las ediciones no usan Model.update: con `omitNull: true`
 * se ignorarían los campos que se vacían.
 */
type Def = {
  table: string;
  /** Columnas que se escriben (las de la validación de core/domain/catalogosInput.ts). */
  columns: string[];
  /** Columnas del SELECT (alias t). */
  select: string;
  join?: string;
  /** Expresiones donde busca `q` (como los LIKE del PHP). */
  search: string[];
  order: string;
  filters?: (f: Record<string, any>, cond: string[], rep: Record<string, unknown>) => void;
  map?: (r: any) => CatalogoRow;
  /** Sugerencias: nombre → SQL que devuelve una columna `text`. */
  suggestions: Record<string, string>;
};

const q = (c: string) => `"${c}"`;
const stamps = `t."createdAt", t."updatedAt"`;

const DEFS: Record<Catalogo, Def> = {
  institutos: {
    table: "GestionInstitutos",
    columns: ["nombre", "referente", "telefono", "email"],
    select: `t.id, t.nombre, t.referente, t.telefono, t.email, ${stamps}`,
    search: ["t.nombre", "t.referente", "t.email"],
    order: "t.nombre ASC, t.id ASC",
    suggestions: { nombres: `SELECT DISTINCT nombre AS text FROM "GestionInstitutos" ORDER BY nombre ASC LIMIT 200` },
  },
  tiposDonacion: {
    table: "GestionTiposDonacion",
    columns: ["tipo", "importe", "intercambio", "notas"],
    select: `t.id, t.tipo, t.importe::text AS importe, t.intercambio, t.notas, ${stamps}`,
    search: ["t.tipo", "t.intercambio", "t.notas"],
    order: "t.tipo ASC, t.id ASC",
    suggestions: { nombres: `SELECT DISTINCT tipo AS text FROM "GestionTiposDonacion" ORDER BY tipo ASC LIMIT 200` },
  },
  proveedores: {
    table: "GestionProveedores",
    columns: ["nombre", "responsable", "telefono", "email", "web", "instagram", "productos", "pais", "provincia"],
    select: `t.id, t.nombre, t.responsable, t.telefono, t.email, t.web, t.instagram, t.productos, t.pais, t.provincia, ${stamps}`,
    search: ["t.nombre", "t.responsable", "t.email", "t.productos"],
    order: "t.nombre ASC, t.id ASC",
    filters: (f, cond, rep) => {
      if (f.pais) {
        cond.push(`lower(t.pais) = lower(:pais)`);
        rep.pais = f.pais;
      }
      if (f.provincia) {
        cond.push(`lower(t.provincia) = lower(:provincia)`);
        rep.provincia = f.provincia;
      }
    },
    map: (r) => ({ ...r, id: Number(r.id), productosLista: productList(r.productos) }),
    suggestions: {
      nombres: `SELECT DISTINCT nombre AS text FROM "GestionProveedores" ORDER BY nombre ASC LIMIT 200`,
      paises: `SELECT DISTINCT pais AS text FROM "GestionProveedores" WHERE pais IS NOT NULL AND pais <> '' ORDER BY pais ASC LIMIT 200`,
      provincias: `SELECT DISTINCT provincia AS text FROM "GestionProveedores" WHERE provincia IS NOT NULL AND provincia <> '' ORDER BY provincia ASC LIMIT 200`,
    },
  },
  speakers: {
    table: "GestionSpeakers",
    columns: ["nombreApellido", "temas", "modalidad", "tipoCharla"],
    select: `t.id, t."nombreApellido", t.temas, t.modalidad, t."tipoCharla", ${stamps}`,
    search: [`t."nombreApellido"`, "t.temas"],
    order: `t."nombreApellido" ASC, t.id ASC`,
    filters: (f, cond, rep) => {
      if (f.modalidad) {
        cond.push(`t.modalidad = :modalidad`);
        rep.modalidad = f.modalidad;
      }
      if (f.tipoCharla) {
        cond.push(`t."tipoCharla" = :tipoCharla`);
        rep.tipoCharla = f.tipoCharla;
      }
    },
    suggestions: {
      nombres: `SELECT DISTINCT "nombreApellido" AS text FROM "GestionSpeakers" ORDER BY "nombreApellido" ASC LIMIT 200`,
    },
  },
  merchandising: {
    table: "GestionMerchandising",
    columns: ["producto", "cantidad", "responsableId"],
    select: `t.id, t.producto, t.cantidad, t."responsableId", s."nombreApellido" AS "responsableNombre", ${stamps}`,
    join: `LEFT JOIN "GestionStaff" s ON s.id = t."responsableId"`,
    search: ["t.producto", `s."nombreApellido"`],
    order: "t.producto ASC, t.id ASC",
    filters: (f, cond, rep) => {
      if (f.responsableId !== null && f.responsableId !== undefined) {
        cond.push(`t."responsableId" = :responsableId`);
        rep.responsableId = f.responsableId;
      }
    },
    map: (r) => ({
      id: Number(r.id),
      producto: r.producto,
      cantidad: Number(r.cantidad),
      responsableId: r.responsableId === null ? null : Number(r.responsableId),
      responsable: r.responsableId === null ? null : { id: Number(r.responsableId), nombreApellido: r.responsableNombre },
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }),
    suggestions: { nombres: `SELECT DISTINCT producto AS text FROM "GestionMerchandising" ORDER BY producto ASC LIMIT 200` },
  },
};

const rowCount = (result: unknown): number => {
  const meta = (result as [unknown, unknown])?.[1];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

const isFkError = (e: unknown) => (e as any)?.name === "SequelizeForeignKeyConstraintError";

const wrapFk = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    if (isFkError(e)) throw new GestionForeignKeyError();
    throw e;
  }
};

const toRow = (def: Def, r: any): CatalogoRow => (def.map ? def.map(r) : { ...r, id: Number(r.id) });

const pick = (def: Def, data: Record<string, unknown>) => {
  const rep: Record<string, unknown> = {};
  for (const c of def.columns) rep[c] = data[c] === undefined ? null : data[c];
  return rep;
};

const baseSelect = (def: Def) => `SELECT ${def.select} FROM ${q(def.table)} t ${def.join ?? ""}`;

export const CatalogosRepository = (): ICatalogosRepository => ({
  async list(kind, filters) {
    const def = DEFS[kind];
    const cond: string[] = [];
    const rep: Record<string, unknown> = {};
    if (filters.q) {
      cond.push(`(${def.search.map((s) => `${s} ILIKE :like`).join(" OR ")})`);
      rep.like = likePattern(String(filters.q));
    }
    def.filters?.(filters, cond, rep);
    const rows = await sequelize.query(
      `${baseSelect(def)} ${cond.length ? `WHERE ${cond.join(" AND ")}` : ""} ORDER BY ${def.order}`,
      { replacements: rep, type: QueryTypes.SELECT },
    );
    return (rows as any[]).map((r) => toRow(def, r));
  },

  async get(kind, id) {
    const def = DEFS[kind];
    const rows = await sequelize.query(`${baseSelect(def)} WHERE t.id = :id`, {
      replacements: { id },
      type: QueryTypes.SELECT,
    });
    return rows.length ? toRow(def, rows[0]) : null;
  },

  insert(kind, data) {
    const def = DEFS[kind];
    return wrapFk(async () => {
      const rep = { ...pick(def, data), now: new Date() };
      const [rows] = (await sequelize.query(
        `INSERT INTO ${q(def.table)} (${def.columns.map(q).join(", ")}, "createdAt", "updatedAt")
         VALUES (${def.columns.map((c) => `:${c}`).join(", ")}, :now, :now) RETURNING id`,
        { replacements: rep },
      )) as unknown as [any[]];
      return Number(rows[0].id);
    });
  },

  update(kind, id, data) {
    const def = DEFS[kind];
    return wrapFk(async () => {
      const rep = { ...pick(def, data), now: new Date(), id };
      const count = rowCount(
        await sequelize.query(
          `UPDATE ${q(def.table)} SET ${def.columns.map((c) => `${q(c)} = :${c}`).join(", ")}, "updatedAt" = :now
            WHERE id = :id`,
          { replacements: rep },
        ),
      );
      return count > 0;
    });
  },

  remove(kind, id) {
    const def = DEFS[kind];
    return wrapFk(async () => {
      const count = rowCount(
        await sequelize.query(`DELETE FROM ${q(def.table)} WHERE id = :id`, { replacements: { id } }),
      );
      return count > 0;
    });
  },

  async suggestions(kind) {
    const out: Record<string, string[]> = {};
    for (const [name, sql] of Object.entries(DEFS[kind].suggestions)) {
      const rows = await sequelize.query<{ text: string }>(sql, { type: QueryTypes.SELECT });
      out[name] = rows.map((r) => r.text).filter((t) => t !== null && t !== "");
    }
    return out;
  },

  async staffExists(id) {
    const rows = await sequelize.query(`SELECT 1 FROM "GestionStaff" WHERE id = :id`, {
      replacements: { id },
      type: QueryTypes.SELECT,
    });
    return rows.length > 0;
  },
});
