import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { likePattern } from "../core/domain/gestionInput.js";
import {
  GestionForeignKeyError,
  type AreaRow,
  type IGestionRepository,
  type StaffRow,
} from "../core/gestionService.js";
import { GestionArea, GestionStaff, GestionStaffArea } from "./models/GestionModels.js";

/**
 * Consultas de la gestión interna. Postgres 9.2: sin FILTER, LATERAL ni ON CONFLICT.
 * Las ediciones van por UPDATE explícito: con `omitNull: true` un Model.update ignoraría los
 * campos que se vacían (email, fecha, encargado).
 */
/** Filas afectadas de un query crudo (metadata de pg). */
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

const STAFF_COLUMNS = `s.id, s."nombreApellido", s.telefono, s.email,
  to_char(s."fechaNacimiento", 'YYYY-MM-DD') AS "fechaNacimiento", s.estado, s."createdAt", s."updatedAt"`;

const attachAreas = async (rows: any[]): Promise<StaffRow[]> => {
  if (!rows.length) return [];
  const links = await sequelize.query<{ staffId: number; id: number; nombre: string }>(
    `SELECT sa."staffId", a.id, a.nombre
       FROM "GestionStaffAreas" sa JOIN "GestionAreas" a ON a.id = sa."areaId"
      WHERE sa."staffId" IN (:ids)
      ORDER BY a.nombre ASC, a.id ASC`,
    { replacements: { ids: rows.map((r) => r.id) }, type: QueryTypes.SELECT },
  );
  const byStaff = new Map<number, Array<{ id: number; nombre: string }>>();
  for (const l of links) {
    const list = byStaff.get(Number(l.staffId)) ?? [];
    list.push({ id: Number(l.id), nombre: l.nombre });
    byStaff.set(Number(l.staffId), list);
  }
  return rows.map((r) => ({ ...r, id: Number(r.id), areas: byStaff.get(Number(r.id)) ?? [] }));
};

const AREA_SELECT = `SELECT a.id, a.nombre, a."encargadoId", s."nombreApellido" AS "encargadoNombre",
    (SELECT COUNT(*) FROM "GestionStaffAreas" sa WHERE sa."areaId" = a.id) AS miembros,
    a."createdAt", a."updatedAt"
  FROM "GestionAreas" a
  LEFT JOIN "GestionStaff" s ON s.id = a."encargadoId"`;

const toAreaRow = (r: any): AreaRow => ({
  id: Number(r.id),
  nombre: r.nombre,
  encargadoId: r.encargadoId === null ? null : Number(r.encargadoId),
  encargado: r.encargadoId === null ? null : { id: Number(r.encargadoId), nombreApellido: r.encargadoNombre },
  miembros: Number(r.miembros) || 0,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const replaceLinks = async (staffId: number, areaIds: number[], transaction: Transaction) => {
  await sequelize.query(`DELETE FROM "GestionStaffAreas" WHERE "staffId" = :staffId`, {
    replacements: { staffId },
    transaction,
  });
  const now = new Date();
  for (const areaId of areaIds) {
    await GestionStaffArea.create({ staffId, areaId, createdAt: now } as any, { transaction });
  }
};

export const GestionRepository = (): IGestionRepository => ({
  async listStaff(filters) {
    const cond: string[] = [];
    const replacements: Record<string, unknown> = {};
    if (filters.q) {
      cond.push(`(s."nombreApellido" ILIKE :like OR s.telefono ILIKE :like OR s.email ILIKE :like
        OR EXISTS (SELECT 1 FROM "GestionStaffAreas" sq JOIN "GestionAreas" aq ON aq.id = sq."areaId"
                   WHERE sq."staffId" = s.id AND aq.nombre ILIKE :like))`);
      replacements.like = likePattern(filters.q);
    }
    if (filters.areaId !== null) {
      cond.push(`EXISTS (SELECT 1 FROM "GestionStaffAreas" sf WHERE sf."staffId" = s.id AND sf."areaId" = :areaId)`);
      replacements.areaId = filters.areaId;
    }
    if (filters.estado) {
      cond.push(`s.estado = :estado`);
      replacements.estado = filters.estado;
    }
    const rows = await sequelize.query(
      `SELECT ${STAFF_COLUMNS} FROM "GestionStaff" s
        ${cond.length ? `WHERE ${cond.join(" AND ")}` : ""}
        ORDER BY s."nombreApellido" ASC, s.id ASC`,
      { replacements, type: QueryTypes.SELECT },
    );
    return attachAreas(rows as any[]);
  },

  async getStaff(id) {
    const rows = await sequelize.query(`SELECT ${STAFF_COLUMNS} FROM "GestionStaff" s WHERE s.id = :id`, {
      replacements: { id },
      type: QueryTypes.SELECT,
    });
    const [row] = await attachAreas(rows as any[]);
    return row ?? null;
  },

  saveStaff(id, data) {
    return wrapFk(() =>
      sequelize.transaction(async (transaction) => {
        const now = new Date();
        let staffId: number;
        if (id === null) {
          const created: any = await GestionStaff.create(
            {
              nombreApellido: data.nombreApellido,
              telefono: data.telefono,
              email: data.email,
              fechaNacimiento: data.fechaNacimiento,
              estado: data.estado,
              createdAt: now,
              updatedAt: now,
            } as any,
            { transaction },
          );
          staffId = Number(created.get("id"));
        } else {
          const count = rowCount(await sequelize.query(
            `UPDATE "GestionStaff" SET "nombreApellido" = :nombreApellido, telefono = :telefono, email = :email,
                "fechaNacimiento" = :fechaNacimiento, estado = :estado, "updatedAt" = :now
              WHERE id = :id`,
            {
              replacements: {
                id,
                nombreApellido: data.nombreApellido,
                telefono: data.telefono,
                email: data.email,
                fechaNacimiento: data.fechaNacimiento,
                estado: data.estado,
                now,
              },
              transaction,
            },
          ));
          if (!count) return null;
          staffId = id;
        }
        await replaceLinks(staffId, data.areaIds, transaction);
        return staffId;
      }),
    );
  },

  deleteStaff(id) {
    return wrapFk(async () => (await GestionStaff.destroy({ where: { id } })) > 0);
  },

  async existingAreaIds(ids) {
    if (!ids.length) return [];
    const rows = await sequelize.query<{ id: number }>(`SELECT id FROM "GestionAreas" WHERE id IN (:ids)`, {
      replacements: { ids },
      type: QueryTypes.SELECT,
    });
    return rows.map((r) => Number(r.id));
  },

  async staffExists(id) {
    return (await GestionStaff.count({ where: { id } })) > 0;
  },

  async listAreas(filters) {
    const cond: string[] = [];
    const replacements: Record<string, unknown> = {};
    if (filters.q) {
      cond.push(`(a.nombre ILIKE :like OR s."nombreApellido" ILIKE :like)`);
      replacements.like = likePattern(filters.q);
    }
    if (filters.encargadoId !== null) {
      cond.push(`a."encargadoId" = :encargadoId`);
      replacements.encargadoId = filters.encargadoId;
    }
    const rows = await sequelize.query(
      `${AREA_SELECT} ${cond.length ? `WHERE ${cond.join(" AND ")}` : ""} ORDER BY a.nombre ASC, a.id ASC`,
      { replacements, type: QueryTypes.SELECT },
    );
    return (rows as any[]).map(toAreaRow);
  },

  async getArea(id) {
    const rows = await sequelize.query(`${AREA_SELECT} WHERE a.id = :id`, {
      replacements: { id },
      type: QueryTypes.SELECT,
    });
    return rows.length ? toAreaRow(rows[0]) : null;
  },

  saveArea(id, data) {
    return wrapFk(async () => {
      const now = new Date();
      if (id === null) {
        const created: any = await GestionArea.create(
          { nombre: data.nombre, encargadoId: data.encargadoId, createdAt: now, updatedAt: now } as any,
        );
        return Number(created.get("id"));
      }
      const count = rowCount(await sequelize.query(
        `UPDATE "GestionAreas" SET nombre = :nombre, "encargadoId" = :encargadoId, "updatedAt" = :now WHERE id = :id`,
        {
          replacements: { id, nombre: data.nombre, encargadoId: data.encargadoId, now },
        },
      ));
      return count ? id : null;
    });
  },

  deleteArea(id) {
    return wrapFk(async () => (await GestionArea.destroy({ where: { id } })) > 0);
  },
});
