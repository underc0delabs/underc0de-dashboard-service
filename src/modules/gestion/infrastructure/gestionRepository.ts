import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { likePattern } from "../core/domain/gestionInput.js";
import { BUSQUEDA_LIMITE, emailKey, fullName, nameKey, phoneKey, staffParaCuenta } from "../core/domain/staffMiembros.js";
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
  to_char(s."fechaNacimiento", 'YYYY-MM-DD') AS "fechaNacimiento", s.estado, s."createdAt", s."updatedAt",
  s."usuarioId", mu.name AS "mName", mu.lastname AS "mLastname", mu.username AS "mUsername", mu.avatar AS "mAvatar"`;
/** La cuenta de la app vinculada (solo datos mínimos: nada de teléfono ni email). */
const STAFF_FROM = `"GestionStaff" s LEFT JOIN "Users" mu ON mu.id = s."usuarioId"`;

/** Nombre completo normalizado en SQL, igual que nameKey (sin tildes, minúscula, solo [a-z0-9]). */
const SQL_NAME_KEY = `btrim(regexp_replace(lower(translate(coalesce(u.name, '') || ' ' || coalesce(u.lastname, ''),
  'ÁÀÄÂÉÈËÊÍÌÏÎÓÒÖÔÚÙÜÛÑáàäâéèëêíìïîóòöôúùüûñ', 'AAAAEEEEIIIIOOOOUUUUNaaaaeeeeiiiioooouuuun')), '[^a-z0-9]+', ' ', 'g'))`;
const SQL_PHONE_KEY = `right(regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g'), 8)`;

const toStaffRow = (r: any) => {
  const { mName, mLastname, mUsername, mAvatar, ...rest } = r;
  const usuarioId = r.usuarioId === null || r.usuarioId === undefined ? null : Number(r.usuarioId);
  return {
    ...rest,
    usuarioId,
    miembro:
      usuarioId === null
        ? null
        : {
            id: usuarioId,
            nombre: fullName({ name: mName, lastname: mLastname, username: mUsername }),
            username: mUsername ?? null,
            avatar: mAvatar ?? null,
          },
  };
};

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
  return rows.map((r) => ({ ...toStaffRow(r), id: Number(r.id), areas: byStaff.get(Number(r.id)) ?? [] }));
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
      `SELECT ${STAFF_COLUMNS} FROM ${STAFF_FROM}
        ${cond.length ? `WHERE ${cond.join(" AND ")}` : ""}
        ORDER BY s."nombreApellido" ASC, s.id ASC`,
      { replacements, type: QueryTypes.SELECT },
    );
    return attachAreas(rows as any[]);
  },

  async getStaff(id) {
    const rows = await sequelize.query(`SELECT ${STAFF_COLUMNS} FROM ${STAFF_FROM} WHERE s.id = :id`, {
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

  async candidatasMiembro(staff) {
    const tels = [...new Set(staff.map((s) => phoneKey(s.telefono)).filter((x): x is string => !!x))];
    const mails = [...new Set(staff.map((s) => emailKey(s.email)).filter((x): x is string => !!x))];
    const nombres = [...new Set(staff.map((s) => nameKey(s.nombreApellido)).filter((x): x is string => !!x))];
    const cond: string[] = [];
    if (tels.length) cond.push(`${SQL_PHONE_KEY} IN (:tels)`);
    if (mails.length) cond.push(`lower(btrim(u.email)) IN (:mails)`);
    if (nombres.length) cond.push(`${SQL_NAME_KEY} IN (:nombres)`);
    if (!cond.length) return [];
    const rows = await sequelize.query<any>(
      `SELECT u.id, u.name, u.lastname, u.username, u.avatar, u.phone, u.email
         FROM "Users" u
        WHERE (${cond.join(" OR ")})
          AND NOT EXISTS (SELECT 1 FROM "GestionStaff" g WHERE g."usuarioId" = u.id)
        ORDER BY u.id ASC
        LIMIT 500`,
      { replacements: { tels, mails, nombres }, type: QueryTypes.SELECT },
    );
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  },

  async setStaffMiembro(id, usuarioId) {
    try {
      return await sequelize.transaction(async (transaction) => {
        const staff = await sequelize.query<{ id: number }>(`SELECT id FROM "GestionStaff" WHERE id = :id FOR UPDATE`, {
          replacements: { id },
          type: QueryTypes.SELECT,
          transaction,
        });
        if (!staff.length) return "staff-no-existe" as const;
        if (usuarioId !== null) {
          const user = await sequelize.query(`SELECT id FROM "Users" WHERE id = :usuarioId`, {
            replacements: { usuarioId },
            type: QueryTypes.SELECT,
            transaction,
          });
          if (!user.length) return "usuario-no-existe" as const;
          const otro = await sequelize.query(
            `SELECT id FROM "GestionStaff" WHERE "usuarioId" = :usuarioId AND id <> :id`,
            { replacements: { usuarioId, id }, type: QueryTypes.SELECT, transaction },
          );
          if (otro.length) return "ya-vinculado" as const;
        }
        await sequelize.query(`UPDATE "GestionStaff" SET "usuarioId" = :usuarioId, "updatedAt" = :now WHERE id = :id`, {
          replacements: { id, usuarioId, now: new Date() },
          transaction,
        });
        return "ok" as const;
      });
    } catch (e) {
      // Carrera con otro vínculo a la misma cuenta (índice único) o la cuenta borrada en el medio.
      if ((e as any)?.name === "SequelizeUniqueConstraintError") return "ya-vinculado";
      if (isFkError(e)) return "usuario-no-existe";
      throw e;
    }
  },

  async setStaffDeUsuario(usuarioId, esStaff) {
    try {
      return await sequelize.transaction(async (transaction) => {
        const q = <T extends object>(sql: string, replacements: Record<string, unknown>) =>
          sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });
        const now = new Date();
        // La cuenta bloqueada: dos marcas a la vez de la misma cuenta van en fila.
        const [user] = await q<any>(
          `SELECT id, name, lastname, username, avatar, phone, email FROM "Users" WHERE id = :usuarioId FOR UPDATE`,
          { usuarioId },
        );
        if (!user) return "usuario-no-existe" as const;
        const [propio] = await q<{ id: number; estado: string }>(
          `SELECT id, estado FROM "GestionStaff" WHERE "usuarioId" = :usuarioId FOR UPDATE`,
          { usuarioId },
        );
        const setEstado = (id: number, estado: string) =>
          sequelize.query(`UPDATE "GestionStaff" SET estado = :estado, "updatedAt" = :now WHERE id = :id`, {
            replacements: { id, estado, now },
            transaction,
          });
        if (!esStaff) {
          if (!propio || propio.estado !== "activo") return { accion: "sin-cambios" as const, staffId: null };
          await setEstado(propio.id, "inactivo");
          return { accion: "desactivado" as const, staffId: null };
        }
        if (propio) {
          if (propio.estado === "activo") return { accion: "sin-cambios" as const, staffId: Number(propio.id) };
          await setEstado(propio.id, "activo");
          return { accion: "reactivado" as const, staffId: Number(propio.id) };
        }
        const sinCuenta = await q<{ id: number; nombreApellido: string; telefono: string; email: string | null }>(
          `SELECT id, "nombreApellido", telefono, email FROM "GestionStaff" WHERE "usuarioId" IS NULL FOR UPDATE`,
          {},
        );
        const mismo = staffParaCuenta(user, sinCuenta);
        if (mismo !== null) {
          await sequelize.query(
            `UPDATE "GestionStaff" SET "usuarioId" = :usuarioId, estado = 'activo', "updatedAt" = :now WHERE id = :id`,
            { replacements: { id: mismo, usuarioId, now }, transaction },
          );
          return { accion: "vinculado" as const, staffId: Number(mismo) };
        }
        const email = emailKey(user.email);
        const [creado] = await q<{ id: number }>(
          `INSERT INTO "GestionStaff" ("nombreApellido", telefono, email, estado, "usuarioId", "createdAt", "updatedAt")
           VALUES (:nombre, :telefono, :email, 'activo', :usuarioId, :now, :now) RETURNING id`,
          {
            nombre: (fullName(user) || `Usuario ${usuarioId}`).slice(0, 150),
            telefono: String(user.phone ?? "").trim().slice(0, 50),
            email: email && email.length <= 150 ? email : null,
            usuarioId,
            now,
          },
        );
        return { accion: "creado" as const, staffId: Number(creado.id) };
      });
    } catch (e) {
      if (isFkError(e)) return "usuario-no-existe";
      throw e;
    }
  },

  async buscarMiembros(q) {
    const replacements: Record<string, unknown> = { like: likePattern(q), limite: BUSQUEDA_LIMITE };
    const cond = [
      `u.username ILIKE :like`,
      `u.name ILIKE :like`,
      `u.lastname ILIKE :like`,
      `(coalesce(u.name, '') || ' ' || coalesce(u.lastname, '')) ILIKE :like`,
      `u.email ILIKE :like`,
    ];
    if (/^\d{1,9}$/.test(q)) {
      cond.push(`u.id = :id`);
      replacements.id = Number(q);
    }
    const rows = await sequelize.query<any>(
      `SELECT u.id, u.name, u.lastname, u.username, u.avatar, g.id AS "staffId"
         FROM "Users" u LEFT JOIN "GestionStaff" g ON g."usuarioId" = u.id
        WHERE ${cond.join(" OR ")}
        ORDER BY (lower(u.username) = lower(:exacto)) DESC, u.name ASC, u.lastname ASC, u.id ASC
        LIMIT :limite`,
      { replacements: { ...replacements, exacto: q }, type: QueryTypes.SELECT },
    );
    return rows.map((r) => ({
      id: Number(r.id),
      nombre: fullName(r),
      username: r.username ?? null,
      avatar: r.avatar ?? null,
      staffId: r.staffId === null || r.staffId === undefined ? null : Number(r.staffId),
    }));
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
