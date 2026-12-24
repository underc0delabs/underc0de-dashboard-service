import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import type { ArchivoTipo } from "../core/domain/archivos.js";
import { likePattern } from "../core/domain/gestionInput.js";
import type { ArchivoRef, EmpresaRow, IGestionE3Repository, PasanteRow, PasantiaRow, PublicacionRow } from "../core/e3Service.js";
import { GestionForeignKeyError } from "../core/gestionService.js";

/**
 * Consultas de empresas, pasantes, pasantías y publicaciones. Postgres 9.2: sin FILTER, LATERAL
 * ni ON CONFLICT. Todo por SQL explícito: con `omitNull: true` un Model.update ignoraría los
 * campos que se vacían (web, email, tipo de donación…).
 */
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

const select = <T = any>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction) =>
  sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction }) as Promise<T[]>;

/** INSERT … RETURNING id. */
const insertId = async (sql: string, replacements: Record<string, unknown>, transaction?: Transaction) => {
  const [rows] = (await sequelize.query(`${sql} RETURNING id`, { replacements, transaction })) as unknown as [any[]];
  return Number(rows[0].id);
};

const exec = async (sql: string, replacements: Record<string, unknown>, transaction?: Transaction) =>
  rowCount(await sequelize.query(sql, { replacements, transaction }));

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/* ---------- Empresas ---------- */

const EMPRESA_SELECT = `SELECT e.id, e.nombre, e.encargado, e.telefono, e.web, e.instagram,
    e."logoArchivo", e."logoNombre", e."contratoArchivo", e."contratoNombre",
    e.contactada, e."realizaDonacion", e."tipoDonacionId", td.tipo AS "tipoDonacion", e."tipoAcuerdo",
    (SELECT COUNT(*) FROM "GestionPasantias" pa WHERE pa."empresaId" = e.id) AS pasantias,
    e."createdAt", e."updatedAt"
  FROM "GestionEmpresas" e
  LEFT JOIN "GestionTiposDonacion" td ON td.id = e."tipoDonacionId"`;

const toEmpresa = (r: any): EmpresaRow => ({
  ...r,
  id: Number(r.id),
  tipoDonacionId: num(r.tipoDonacionId),
  pasantias: Number(r.pasantias) || 0,
  contactada: r.contactada === true,
  realizaDonacion: r.realizaDonacion === true,
});

/* ---------- Pasantes ---------- */

const PASANTE_SELECT = `SELECT p.id, p."nombreApellido", p.telefono, p.email, p."institutoId", i.nombre AS instituto,
    p."tipoPractica", p."insercionLaboral", p."cvArchivo", p."cvNombre", p."createdAt", p."updatedAt"
  FROM "GestionPasantes" p
  LEFT JOIN "GestionInstitutos" i ON i.id = p."institutoId"`;

const toPasante = (r: any): PasanteRow => ({
  ...r,
  id: Number(r.id),
  institutoId: num(r.institutoId),
  insercionLaboral: r.insercionLaboral === true,
});

/* ---------- Pasantías ---------- */

const PASANTIA_SELECT = `SELECT pa.id, pa."pasanteId", p."nombreApellido" AS pasante, pa."empresaId", e.nombre AS empresa,
    pa.modalidad, to_char(pa."fechaInicio", 'YYYY-MM-DD') AS "fechaInicio",
    to_char(pa."fechaFin", 'YYYY-MM-DD') AS "fechaFin", pa."tieneSeguro", pa.notas, pa."createdAt", pa."updatedAt"
  FROM "GestionPasantias" pa
  JOIN "GestionPasantes" p ON p.id = pa."pasanteId"
  JOIN "GestionEmpresas" e ON e.id = pa."empresaId"`;

const toPasantia = (r: any): PasantiaRow => ({
  ...r,
  id: Number(r.id),
  pasanteId: Number(r.pasanteId),
  empresaId: Number(r.empresaId),
  tieneSeguro: r.tieneSeguro === true,
});

/* ---------- Publicaciones ---------- */

const PUBLICACION_SELECT = `SELECT id, titulo, descripcion, medios, estado,
    to_char("fechaPublicacion", 'YYYY-MM-DD') AS "fechaPublicacion", "flyerArchivo", "flyerNombre", "createdAt", "updatedAt"
  FROM "GestionPublicaciones"`;

const toPublicacion = (r: any): PublicacionRow => ({
  ...r,
  id: Number(r.id),
  medios: String(r.medios ?? "")
    .split(",")
    .filter(Boolean),
});

const where = (cond: string[]) => (cond.length ? `WHERE ${cond.join(" AND ")}` : "");

/** Columnas de archivo por tipo (tabla, columna en disco, columna nombre original). */
const ARCHIVO_COLS: Record<ArchivoTipo, { tabla: string; archivo: string; nombre: string }> = {
  logo: { tabla: "GestionEmpresas", archivo: "logoArchivo", nombre: "logoNombre" },
  contrato: { tabla: "GestionEmpresas", archivo: "contratoArchivo", nombre: "contratoNombre" },
  cv: { tabla: "GestionPasantes", archivo: "cvArchivo", nombre: "cvNombre" },
  flyer: { tabla: "GestionPublicaciones", archivo: "flyerArchivo", nombre: "flyerNombre" },
};

/** UPDATE con archivos opcionales: devuelve los anteriores de los campos que cambian (o null si no existe). */
const updateConArchivos = async (
  tabla: string,
  id: number,
  sets: string,
  replacements: Record<string, unknown>,
  archivos: Partial<Record<ArchivoTipo, ArchivoRef | undefined>>,
): Promise<Partial<Record<ArchivoTipo, string | null>> | null> =>
  sequelize.transaction(async (transaction) => {
    const tipos = (Object.keys(archivos) as ArchivoTipo[]).filter((t) => archivos[t]);
    const cols = tipos.map((t) => `"${ARCHIVO_COLS[t].archivo}"`);
    const prev = await select(
      `SELECT id${cols.length ? `, ${cols.join(", ")}` : ""} FROM "${tabla}" WHERE id = :id FOR UPDATE`,
      { id },
      transaction,
    );
    if (!prev.length) return null;
    let extra = "";
    const rep: Record<string, unknown> = { ...replacements, id, now: new Date() };
    for (const t of tipos) {
      extra += `, "${ARCHIVO_COLS[t].archivo}" = :${t}Archivo, "${ARCHIVO_COLS[t].nombre}" = :${t}Nombre`;
      rep[`${t}Archivo`] = archivos[t]!.archivo;
      rep[`${t}Nombre`] = archivos[t]!.nombre;
    }
    await exec(`UPDATE "${tabla}" SET ${sets}${extra}, "updatedAt" = :now WHERE id = :id`, rep, transaction);
    const out: Partial<Record<ArchivoTipo, string | null>> = {};
    for (const t of tipos) out[t] = prev[0][ARCHIVO_COLS[t].archivo] ?? null;
    return out;
  });

const deleteReturning = async (tabla: string, id: number, cols: string[]) => {
  const [rows] = (await sequelize.query(
    `DELETE FROM "${tabla}" WHERE id = :id RETURNING ${cols.map((c) => `"${c}"`).join(", ") || "id"}`,
    { replacements: { id } },
  )) as unknown as [any[]];
  return rows?.[0] ?? null;
};

const exists = async (tabla: string, id: number) =>
  (await select(`SELECT 1 AS x FROM "${tabla}" WHERE id = :id`, { id })).length > 0;

export const GestionE3Repository = (): IGestionE3Repository => ({
  async listEmpresas(f) {
    const cond: string[] = [];
    const rep: Record<string, unknown> = {};
    if (f.q) {
      cond.push(`(e.nombre ILIKE :like OR e.encargado ILIKE :like OR e.telefono ILIKE :like)`);
      rep.like = likePattern(f.q);
    }
    if (f.contactada !== null) {
      cond.push(`e.contactada = :contactada`);
      rep.contactada = f.contactada;
    }
    if (f.realizaDonacion !== null) {
      cond.push(`e."realizaDonacion" = :realizaDonacion`);
      rep.realizaDonacion = f.realizaDonacion;
    }
    if (f.tipoDonacionId !== null) {
      cond.push(`e."tipoDonacionId" = :tipoDonacionId`);
      rep.tipoDonacionId = f.tipoDonacionId;
    }
    return (await select(`${EMPRESA_SELECT} ${where(cond)} ORDER BY e.nombre ASC, e.id ASC`, rep)).map(toEmpresa);
  },
  async getEmpresa(id) {
    const rows = await select(`${EMPRESA_SELECT} WHERE e.id = :id`, { id });
    return rows.length ? toEmpresa(rows[0]) : null;
  },
  createEmpresa(d, files) {
    const now = new Date();
    return wrapFk(() =>
      insertId(
        `INSERT INTO "GestionEmpresas" (nombre, encargado, telefono, web, instagram, "logoArchivo", "logoNombre",
           "contratoArchivo", "contratoNombre", contactada, "realizaDonacion", "tipoDonacionId", "tipoAcuerdo", "createdAt", "updatedAt")
         VALUES (:nombre, :encargado, :telefono, :web, :instagram, :logoArchivo, :logoNombre, :contratoArchivo, :contratoNombre,
           :contactada, :realizaDonacion, :tipoDonacionId, :tipoAcuerdo, :now, :now)`,
        {
          ...d,
          logoArchivo: files.logo?.archivo ?? null,
          logoNombre: files.logo?.nombre ?? null,
          contratoArchivo: files.contrato?.archivo ?? null,
          contratoNombre: files.contrato?.nombre ?? null,
          now,
        },
      ),
    );
  },
  updateEmpresa(id, d, files) {
    return wrapFk(() =>
      updateConArchivos(
        "GestionEmpresas",
        id,
        `nombre = :nombre, encargado = :encargado, telefono = :telefono, web = :web, instagram = :instagram,
         contactada = :contactada, "realizaDonacion" = :realizaDonacion, "tipoDonacionId" = :tipoDonacionId,
         "tipoAcuerdo" = :tipoAcuerdo`,
        { ...d },
        { logo: files.logo, contrato: files.contrato },
      ),
    );
  },
  async deleteEmpresa(id) {
    const r = await wrapFk(() => deleteReturning("GestionEmpresas", id, ["logoArchivo", "contratoArchivo"]));
    return r ? { logo: r.logoArchivo ?? null, contrato: r.contratoArchivo ?? null } : null;
  },

  async listPasantes(f) {
    const cond: string[] = [];
    const rep: Record<string, unknown> = {};
    if (f.q) {
      cond.push(`(p."nombreApellido" ILIKE :like OR p.telefono ILIKE :like OR p.email ILIKE :like OR i.nombre ILIKE :like)`);
      rep.like = likePattern(f.q);
    }
    if (f.institutoId !== null) {
      cond.push(`p."institutoId" = :institutoId`);
      rep.institutoId = f.institutoId;
    }
    if (f.tipoPractica) {
      cond.push(`p."tipoPractica" = :tipoPractica`);
      rep.tipoPractica = f.tipoPractica;
    }
    if (f.insercionLaboral !== null) {
      cond.push(`p."insercionLaboral" = :insercionLaboral`);
      rep.insercionLaboral = f.insercionLaboral;
    }
    return (await select(`${PASANTE_SELECT} ${where(cond)} ORDER BY p."nombreApellido" ASC, p.id ASC`, rep)).map(toPasante);
  },
  async getPasante(id) {
    const rows = await select(`${PASANTE_SELECT} WHERE p.id = :id`, { id });
    return rows.length ? toPasante(rows[0]) : null;
  },
  createPasante(d, cv) {
    const now = new Date();
    return wrapFk(() =>
      insertId(
        `INSERT INTO "GestionPasantes" ("nombreApellido", telefono, email, "institutoId", "tipoPractica", "insercionLaboral",
           "cvArchivo", "cvNombre", "createdAt", "updatedAt")
         VALUES (:nombreApellido, :telefono, :email, :institutoId, :tipoPractica, :insercionLaboral, :cvArchivo, :cvNombre, :now, :now)`,
        { ...d, cvArchivo: cv?.archivo ?? null, cvNombre: cv?.nombre ?? null, now },
      ),
    );
  },
  updatePasante(id, d, cv) {
    return wrapFk(() =>
      updateConArchivos(
        "GestionPasantes",
        id,
        `"nombreApellido" = :nombreApellido, telefono = :telefono, email = :email, "institutoId" = :institutoId,
         "tipoPractica" = :tipoPractica, "insercionLaboral" = :insercionLaboral`,
        { ...d },
        { cv },
      ),
    );
  },
  async deletePasante(id) {
    const r = await wrapFk(() => deleteReturning("GestionPasantes", id, ["cvArchivo"]));
    return r ? { cv: r.cvArchivo ?? null } : null;
  },

  async listPasantias(f, hoy) {
    const cond: string[] = [];
    const rep: Record<string, unknown> = { hoy };
    if (f.q) {
      cond.push(`(p."nombreApellido" ILIKE :like OR e.nombre ILIKE :like)`);
      rep.like = likePattern(f.q);
    }
    if (f.pasanteId !== null) {
      cond.push(`pa."pasanteId" = :pasanteId`);
      rep.pasanteId = f.pasanteId;
    }
    if (f.empresaId !== null) {
      cond.push(`pa."empresaId" = :empresaId`);
      rep.empresaId = f.empresaId;
    }
    if (f.estado === "programada") cond.push(`pa."fechaInicio" > CAST(:hoy AS date)`);
    else if (f.estado === "en_curso") {
      cond.push(`pa."fechaInicio" <= CAST(:hoy AS date) AND (pa."fechaFin" IS NULL OR pa."fechaFin" >= CAST(:hoy AS date))`);
    } else if (f.estado === "finalizada") cond.push(`pa."fechaFin" IS NOT NULL AND pa."fechaFin" < CAST(:hoy AS date)`);
    if (f.tieneSeguro !== null) {
      cond.push(`pa."tieneSeguro" = :tieneSeguro`);
      rep.tieneSeguro = f.tieneSeguro;
    }
    if (f.modalidad) {
      cond.push(`pa.modalidad = :modalidad`);
      rep.modalidad = f.modalidad;
    }
    return (await select(`${PASANTIA_SELECT} ${where(cond)} ORDER BY pa."fechaInicio" DESC, pa.id DESC`, rep)).map(toPasantia);
  },
  async getPasantia(id) {
    const rows = await select(`${PASANTIA_SELECT} WHERE pa.id = :id`, { id });
    return rows.length ? toPasantia(rows[0]) : null;
  },
  savePasantia(id, d) {
    return wrapFk(async () => {
      const now = new Date();
      if (id === null) {
        return insertId(
          `INSERT INTO "GestionPasantias" ("pasanteId", "empresaId", modalidad, "fechaInicio", "fechaFin", "tieneSeguro", notas,
             "createdAt", "updatedAt")
           VALUES (:pasanteId, :empresaId, :modalidad, :fechaInicio, :fechaFin, :tieneSeguro, :notas, :now, :now)`,
          { ...d, now },
        );
      }
      const n = await exec(
        `UPDATE "GestionPasantias" SET "pasanteId" = :pasanteId, "empresaId" = :empresaId, modalidad = :modalidad,
           "fechaInicio" = :fechaInicio, "fechaFin" = :fechaFin, "tieneSeguro" = :tieneSeguro, notas = :notas, "updatedAt" = :now
         WHERE id = :id`,
        { ...d, id, now },
      );
      return n ? id : null;
    });
  },
  async deletePasantia(id) {
    return (await exec(`DELETE FROM "GestionPasantias" WHERE id = :id`, { id })) > 0;
  },

  async listPublicaciones(f) {
    const cond: string[] = [];
    const rep: Record<string, unknown> = {};
    if (f.q) {
      cond.push(`(titulo ILIKE :like OR descripcion ILIKE :like)`);
      rep.like = likePattern(f.q);
    }
    if (f.medio) {
      // FIND_IN_SET(?, medio): el medio está en la lista separada por comas.
      cond.push(`(',' || medios || ',') LIKE :medioLike`);
      rep.medioLike = `%,${f.medio},%`;
    }
    if (f.estado) {
      cond.push(`estado = :estado`);
      rep.estado = f.estado;
    }
    return (await select(`${PUBLICACION_SELECT} ${where(cond)} ORDER BY "fechaPublicacion" DESC, titulo ASC, id ASC`, rep)).map(
      toPublicacion,
    );
  },
  async getPublicacion(id) {
    const rows = await select(`${PUBLICACION_SELECT} WHERE id = :id`, { id });
    return rows.length ? toPublicacion(rows[0]) : null;
  },
  createPublicacion(d, flyer) {
    return insertId(
      `INSERT INTO "GestionPublicaciones" (titulo, descripcion, medios, estado, "fechaPublicacion", "flyerArchivo", "flyerNombre",
         "createdAt", "updatedAt")
       VALUES (:titulo, :descripcion, :medios, :estado, :fechaPublicacion, :flyerArchivo, :flyerNombre, :now, :now)`,
      {
        ...d,
        medios: d.medios.join(","),
        flyerArchivo: flyer?.archivo ?? null,
        flyerNombre: flyer?.nombre ?? null,
        now: new Date(),
      },
    );
  },
  updatePublicacion(id, d, flyer) {
    return updateConArchivos(
      "GestionPublicaciones",
      id,
      `titulo = :titulo, descripcion = :descripcion, medios = :medios, estado = :estado, "fechaPublicacion" = :fechaPublicacion`,
      { ...d, medios: d.medios.join(",") },
      { flyer },
    );
  },
  async deletePublicacion(id) {
    const r = await deleteReturning("GestionPublicaciones", id, ["flyerArchivo"]);
    return r ? { flyer: r.flyerArchivo ?? null } : null;
  },

  tipoDonacionExists: (id) => exists("GestionTiposDonacion", id),
  institutoExists: (id) => exists("GestionInstitutos", id),
  pasanteExists: (id) => exists("GestionPasantes", id),
  empresaExists: (id) => exists("GestionEmpresas", id),

  async opciones() {
    const op = async (sql: string) => (await select(sql)).map((r: any) => ({ id: Number(r.id), text: String(r.text) }));
    const [tiposDonacion, institutos, pasantes, empresas] = await Promise.all([
      op(`SELECT id, tipo AS text FROM "GestionTiposDonacion" ORDER BY tipo ASC, id ASC`),
      op(`SELECT id, nombre AS text FROM "GestionInstitutos" ORDER BY nombre ASC, id ASC`),
      op(`SELECT id, "nombreApellido" AS text FROM "GestionPasantes" ORDER BY "nombreApellido" ASC, id ASC`),
      op(`SELECT id, nombre AS text FROM "GestionEmpresas" ORDER BY nombre ASC, id ASC`),
    ]);
    return { tiposDonacion, institutos, pasantes, empresas };
  },

  async archivoDe(tipo, id) {
    const c = ARCHIVO_COLS[tipo];
    const rows = await select(`SELECT "${c.archivo}" AS archivo, "${c.nombre}" AS nombre FROM "${c.tabla}" WHERE id = :id`, { id });
    if (!rows.length || !rows[0].archivo) return null;
    return { archivo: String(rows[0].archivo), nombre: rows[0].nombre ?? null };
  },
});
