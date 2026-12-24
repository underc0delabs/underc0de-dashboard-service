import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import type { TareaInput } from "../core/domain/tareasInput.js";
import type { ColumnaRow, ComentarioRow, ITareasRepository, TareaRow } from "../core/tareasService.js";

/**
 * Consultas del kanban de Underc0de Day. Postgres 9.2, SQL explícito. Toda fila se busca con su
 * edición (las tareas tienen edicion_id; comentarios e imágenes, a través de su tarea).
 */
const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction }) as Promise<T[]>;

const rowCount = (result: unknown): number => {
  const meta = (result as [unknown, unknown])?.[1];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};
const exec = async (sql: string, replacements: Record<string, unknown>, transaction?: Transaction) =>
  rowCount(await sequelize.query(sql, { replacements, transaction }));
const insertId = async (sql: string, replacements: Record<string, unknown>, transaction?: Transaction) => {
  const [rows] = (await sequelize.query(`${sql} RETURNING id`, { replacements, transaction })) as unknown as [any[]];
  return Number(rows[0].id);
};

const TAREA_SELECT = `SELECT t.id, t.titulo, t.descripcion, t.columna_id AS "columnaId", t.responsable_id AS "responsableId",
    s.nombre AS responsable, t.prioridad, to_char(t.fecha_estimada, 'YYYY-MM-DD') AS "fechaEstimada", t.orden,
    (SELECT COUNT(*) FROM ucday_tarea_comentarios c WHERE c.tarea_id = t.id) AS "nComentarios",
    (SELECT COUNT(*) FROM ucday_tarea_imagenes i WHERE i.tarea_id = t.id) AS "nImagenes"
  FROM ucday_tareas t
  LEFT JOIN ucday_staff s ON s.id = t.responsable_id`;

const toTarea = (r: any): TareaRow => ({
  ...r,
  id: Number(r.id),
  columnaId: Number(r.columnaId),
  responsableId: r.responsableId === null ? null : Number(r.responsableId),
  orden: Number(r.orden),
  nComentarios: Number(r.nComentarios) || 0,
  nImagenes: Number(r.nImagenes) || 0,
});
const toColumna = (r: any): ColumnaRow => ({ id: Number(r.id), nombre: r.nombre, orden: Number(r.orden) });

/** Siguiente orden al final de una columna de tareas. */
const ordenFinal = async (columnaId: number, t?: Transaction) =>
  Number(
    (await select<{ n: number }>(`SELECT COALESCE(MAX(orden), -1) + 1 AS n FROM ucday_tareas WHERE columna_id = :columnaId`, { columnaId }, t))[0]
      ?.n,
  ) || 0;

/** Reasigna orden 0..n-1 a las tareas de una columna, respetando el orden actual. */
const compactar = async (columnaId: number, t: Transaction) => {
  const rows = await select<{ id: number }>(`SELECT id FROM ucday_tareas WHERE columna_id = :columnaId ORDER BY orden, id`, { columnaId }, t);
  for (let i = 0; i < rows.length; i++) {
    await exec(`UPDATE ucday_tareas SET orden = :i WHERE id = :id AND orden <> :i`, { i, id: Number(rows[i].id) }, t);
  }
};

export const TareasRepository = (): ITareasRepository => ({
  async edicionExiste(edicionId) {
    return (await select(`SELECT 1 FROM ucday_ediciones WHERE id = :edicionId`, { edicionId })).length > 0;
  },

  async listColumnas(edicionId) {
    return (
      await select(`SELECT id, nombre, orden FROM ucday_tareas_columnas WHERE edicion_id = :edicionId ORDER BY orden, id`, { edicionId })
    ).map(toColumna);
  },

  async crearColumnasIniciales(edicionId, nombres) {
    await sequelize.transaction(async (t) => {
      // Bloquea la edición: dos pedidos simultáneos no crean dos juegos de columnas.
      await select(`SELECT id FROM ucday_ediciones WHERE id = :edicionId FOR UPDATE`, { edicionId }, t);
      const hay = await select(`SELECT 1 FROM ucday_tareas_columnas WHERE edicion_id = :edicionId LIMIT 1`, { edicionId }, t);
      if (hay.length) return;
      for (let i = 0; i < nombres.length; i++) {
        await exec(
          `INSERT INTO ucday_tareas_columnas (edicion_id, nombre, orden, created_at, updated_at) VALUES (:edicionId, :nombre, :i, now(), now())`,
          { edicionId, nombre: nombres[i], i },
          t,
        );
      }
    });
  },

  async getColumna(edicionId, id) {
    const r = await select(`SELECT id, nombre, orden FROM ucday_tareas_columnas WHERE id = :id AND edicion_id = :edicionId`, { id, edicionId });
    return r[0] ? toColumna(r[0]) : null;
  },

  async createColumna(edicionId, nombre) {
    return sequelize.transaction(async (t) => {
      await select(`SELECT id FROM ucday_ediciones WHERE id = :edicionId FOR UPDATE`, { edicionId }, t);
      const orden =
        Number(
          (await select<{ n: number }>(`SELECT COALESCE(MAX(orden), -1) + 1 AS n FROM ucday_tareas_columnas WHERE edicion_id = :edicionId`, { edicionId }, t))[0]?.n,
        ) || 0;
      const id = await insertId(
        `INSERT INTO ucday_tareas_columnas (edicion_id, nombre, orden, created_at, updated_at) VALUES (:edicionId, :nombre, :orden, now(), now())`,
        { edicionId, nombre, orden },
        t,
      );
      return { id, nombre, orden };
    });
  },

  async renameColumna(edicionId, id, nombre) {
    return (
      (await exec(`UPDATE ucday_tareas_columnas SET nombre = :nombre, updated_at = now() WHERE id = :id AND edicion_id = :edicionId`, {
        id,
        edicionId,
        nombre,
      })) > 0
    );
  },

  async deleteColumna(edicionId, id) {
    return sequelize.transaction(async (t) => {
      await select(`SELECT id FROM ucday_ediciones WHERE id = :edicionId FOR UPDATE`, { edicionId }, t);
      const col = await select(`SELECT id FROM ucday_tareas_columnas WHERE id = :id AND edicion_id = :edicionId`, { id, edicionId }, t);
      if (!col.length) return "no_existe" as const;
      const n = Number((await select<{ n: number }>(`SELECT COUNT(*) AS n FROM ucday_tareas WHERE columna_id = :id`, { id }, t))[0]?.n) || 0;
      if (n > 0) return "con_tareas" as const;
      const tot =
        Number((await select<{ n: number }>(`SELECT COUNT(*) AS n FROM ucday_tareas_columnas WHERE edicion_id = :edicionId`, { edicionId }, t))[0]?.n) || 0;
      if (tot <= 1) return "ultima" as const;
      await exec(`DELETE FROM ucday_tareas_columnas WHERE id = :id AND edicion_id = :edicionId`, { id, edicionId }, t);
      return "ok" as const;
    });
  },

  async moverColumna(edicionId, id, dir) {
    return sequelize.transaction(async (t) => {
      await select(`SELECT id FROM ucday_ediciones WHERE id = :edicionId FOR UPDATE`, { edicionId }, t);
      const cols = await select<{ id: number }>(
        `SELECT id FROM ucday_tareas_columnas WHERE edicion_id = :edicionId ORDER BY orden, id`,
        { edicionId },
        t,
      );
      const ids = cols.map((c) => Number(c.id));
      const i = ids.indexOf(id);
      const j = dir === "izq" ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= ids.length) return false;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      // Se renumera todo (0..n-1): con órdenes repetidos el intercambio igual funciona (PHP no).
      for (let k = 0; k < ids.length; k++) {
        await exec(`UPDATE ucday_tareas_columnas SET orden = :k, updated_at = now() WHERE id = :id`, { k, id: ids[k] }, t);
      }
      return true;
    });
  },

  async listTareas(edicionId) {
    return (await select(`${TAREA_SELECT} WHERE t.edicion_id = :edicionId ORDER BY t.orden, t.id`, { edicionId })).map(toTarea);
  },

  async getTarea(edicionId, id) {
    const r = await select(`${TAREA_SELECT} WHERE t.id = :id AND t.edicion_id = :edicionId`, { id, edicionId });
    return r[0] ? toTarea(r[0]) : null;
  },

  async staffDeEdicion(edicionId) {
    return (await select(`SELECT id, nombre FROM ucday_staff WHERE edicion_id = :edicionId ORDER BY nombre, id`, { edicionId })).map(
      (r: any) => ({ id: Number(r.id), nombre: r.nombre }),
    );
  },

  async staffExiste(edicionId, staffId) {
    return (await select(`SELECT 1 FROM ucday_staff WHERE id = :staffId AND edicion_id = :edicionId`, { staffId, edicionId })).length > 0;
  },

  async createTarea(edicionId, i: TareaInput) {
    return sequelize.transaction(async (t) => {
      await select(`SELECT id FROM ucday_tareas_columnas WHERE id = :columnaId FOR UPDATE`, { columnaId: i.columnaId }, t);
      const orden = await ordenFinal(i.columnaId, t);
      return insertId(
        `INSERT INTO ucday_tareas (edicion_id, columna_id, responsable_id, titulo, descripcion, prioridad, fecha_estimada, orden, created_at, updated_at)
         VALUES (:edicionId, :columnaId, :responsableId, :titulo, :descripcion, :prioridad, :fechaEstimada, :orden, now(), now())`,
        { edicionId, ...i, orden },
        t,
      );
    });
  },

  async updateTarea(edicionId, id, i: TareaInput) {
    return sequelize.transaction(async (t) => {
      const prev = await select<{ columna_id: number }>(
        `SELECT columna_id FROM ucday_tareas WHERE id = :id AND edicion_id = :edicionId FOR UPDATE`,
        { id, edicionId },
        t,
      );
      if (!prev.length) return false;
      const cambiaColumna = Number(prev[0].columna_id) !== i.columnaId;
      // Distinto de PHP (conservaba el orden viejo): si cambia de columna desde el modal, va al final.
      const orden = cambiaColumna ? await ordenFinal(i.columnaId, t) : null;
      await exec(
        `UPDATE ucday_tareas SET titulo = :titulo, descripcion = :descripcion, columna_id = :columnaId,
            responsable_id = :responsableId, prioridad = :prioridad, fecha_estimada = :fechaEstimada,
            orden = COALESCE(:orden, orden), updated_at = now()
          WHERE id = :id AND edicion_id = :edicionId`,
        { id, edicionId, ...i, orden },
        t,
      );
      if (cambiaColumna) await compactar(Number(prev[0].columna_id), t);
      return true;
    });
  },

  async deleteTarea(edicionId, id) {
    return sequelize.transaction(async (t) => {
      const prev = await select<{ columna_id: number }>(
        `SELECT columna_id FROM ucday_tareas WHERE id = :id AND edicion_id = :edicionId FOR UPDATE`,
        { id, edicionId },
        t,
      );
      if (!prev.length) return null;
      const imgs = await select<{ archivo: string }>(`SELECT archivo FROM ucday_tarea_imagenes WHERE tarea_id = :id`, { id }, t);
      await exec(`DELETE FROM ucday_tareas WHERE id = :id AND edicion_id = :edicionId`, { id, edicionId }, t);
      return imgs.map((r) => r.archivo);
    });
  },

  async moverTarea(edicionId, id, columnaId, ordenIds) {
    return sequelize.transaction(async (t) => {
      const prev = await select<{ columna_id: number }>(
        `SELECT columna_id FROM ucday_tareas WHERE id = :id AND edicion_id = :edicionId FOR UPDATE`,
        { id, edicionId },
        t,
      );
      if (!prev.length) return false;
      const origen = Number(prev[0].columna_id);
      await exec(`UPDATE ucday_tareas SET columna_id = :columnaId, updated_at = now() WHERE id = :id`, { id, columnaId }, t);
      // Como PHP: la columna destino toma el orden recibido (solo ids de esa columna y edición).
      let i = 0;
      for (const tid of ordenIds) {
        const n = await exec(
          `UPDATE ucday_tareas SET orden = :i WHERE id = :tid AND columna_id = :columnaId AND edicion_id = :edicionId`,
          { i, tid, columnaId, edicionId },
          t,
        );
        if (n > 0) i++;
      }
      await compactar(columnaId, t);
      // Distinto de PHP: también se compacta la columna de origen.
      if (origen !== columnaId) await compactar(origen, t);
      return true;
    });
  },

  async listComentarios(tareaId) {
    return (
      await select(
        `SELECT id, autor, texto, created_at AS "createdAt" FROM ucday_tarea_comentarios WHERE tarea_id = :tareaId ORDER BY created_at, id`,
        { tareaId },
      )
    ).map((r: any) => ({ ...r, id: Number(r.id) }));
  },

  async createComentario(tareaId, autor, autorAdminId, texto) {
    const [rows] = (await sequelize.query(
      `INSERT INTO ucday_tarea_comentarios (tarea_id, autor, autor_admin_id, texto, created_at, updated_at)
       VALUES (:tareaId, :autor, :autorAdminId, :texto, now(), now()) RETURNING id, autor, texto, created_at AS "createdAt"`,
      { replacements: { tareaId, autor, autorAdminId, texto } },
    )) as unknown as [any[]];
    return { ...rows[0], id: Number(rows[0].id) } as ComentarioRow;
  },

  async getComentario(edicionId, id) {
    const r = await select(
      `SELECT c.id, c.autor_admin_id AS "autorAdminId" FROM ucday_tarea_comentarios c
         JOIN ucday_tareas t ON t.id = c.tarea_id WHERE c.id = :id AND t.edicion_id = :edicionId`,
      { id, edicionId },
    );
    return r[0] ? { id: Number(r[0].id), autorAdminId: r[0].autorAdminId === null ? null : Number(r[0].autorAdminId) } : null;
  },

  async deleteComentario(edicionId, id) {
    return (
      (await exec(
        `DELETE FROM ucday_tarea_comentarios WHERE id = :id AND tarea_id IN (SELECT id FROM ucday_tareas WHERE edicion_id = :edicionId)`,
        { id, edicionId },
      )) > 0
    );
  },

  async listImagenes(tareaId) {
    return (await select(`SELECT id, archivo FROM ucday_tarea_imagenes WHERE tarea_id = :tareaId ORDER BY id`, { tareaId })).map((r: any) => ({
      id: Number(r.id),
      archivo: r.archivo,
    }));
  },

  async createImagen(tareaId, archivo) {
    return insertId(`INSERT INTO ucday_tarea_imagenes (tarea_id, archivo, created_at, updated_at) VALUES (:tareaId, :archivo, now(), now())`, {
      tareaId,
      archivo,
    });
  },

  async getImagen(edicionId, id) {
    const r = await select(
      `SELECT i.id, i.archivo FROM ucday_tarea_imagenes i JOIN ucday_tareas t ON t.id = i.tarea_id WHERE i.id = :id AND t.edicion_id = :edicionId`,
      { id, edicionId },
    );
    return r[0] ? { id: Number(r[0].id), archivo: r[0].archivo } : null;
  },

  async getImagenPorId(id) {
    const r = await select(`SELECT id, archivo FROM ucday_tarea_imagenes WHERE id = :id`, { id });
    return r[0] ? { id: Number(r[0].id), archivo: r[0].archivo } : null;
  },

  async deleteImagen(edicionId, id) {
    const [rows] = (await sequelize.query(
      `DELETE FROM ucday_tarea_imagenes WHERE id = :id AND tarea_id IN (SELECT id FROM ucday_tareas WHERE edicion_id = :edicionId) RETURNING archivo`,
      { replacements: { id, edicionId } },
    )) as unknown as [any[]];
    return rows[0]?.archivo ?? null;
  },

  async nombreAdmin(adminId) {
    const r = await select<{ name: string }>(`SELECT name FROM "AdminUsers" WHERE id = :adminId`, { adminId });
    return r[0]?.name ?? null;
  },
});
