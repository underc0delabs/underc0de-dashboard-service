import crypto from "crypto";
import fs from "fs";
import path from "path";
import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import {
  ARCHIVO_CONFIG,
  contenidoCoincide,
  nombreAleatorio,
  nombreEnDiscoValido,
  type ArchivoTipo,
} from "../core/domain/archivos.js";
import type { IGestionArchivos } from "../core/e3Service.js";
import {
  E3_KEYS,
  extensionPermitida,
  legacyArchivo,
  legacyIdOf,
  mapEmpresa,
  mapPasante,
  mapPasantia,
  mapPublicacion,
  type LegacyArchivo,
  type LegacyE3,
} from "../core/legacyImportE3.js";

/**
 * Aplica la importación de empresas, pasantes, pasantías y publicaciones (ver core/legacyImportE3.ts)
 * dentro de la transacción de runLegacyImport. Solo toca las tablas cuya lista trae el export.
 *
 * - Filas importadas (legacyId): se crean o actualizan con los datos de gestión; las que gestión
 *   ya no tiene se borran (un pasante o empresa con pasantías creadas desde el panel no se borra:
 *   se avisa). Lo creado desde el panel (legacyId NULL) no se toca.
 * - Adjuntos: solo con `archivosDir` (copia de uploads/ de gestión: cv, logos, contratos, flyers).
 *   Se comparan por sha256: si ya está igual, no se copia de nuevo. Un archivo que falta en el
 *   origen no borra el que ya tenemos. En simulación no se escribe ni se borra nada en disco.
 *   Los archivos reemplazados se borran recién después del COMMIT (ver finishE3Files).
 */
export type TablaSummary = { created: number; updated: number; unchanged: number; deleted: number; total: number };
export type ArchivosSummary = { copied: number; unchanged: number; removed: number; missing: number; withoutDir: number };
export type E3ImportSummary = {
  empresas?: TablaSummary;
  pasantes?: TablaSummary;
  pasantias?: TablaSummary;
  publicaciones?: TablaSummary;
  archivos: ArchivosSummary;
  warnings: string[];
};

export type E3FileOps = {
  /** Copiados en esta corrida (se borran si la transacción no se confirma). */
  copied: Array<[ArchivoTipo, string]>;
  /** Reemplazados o de filas borradas (se borran después del COMMIT). */
  toDelete: Array<[ArchivoTipo, string]>;
};

const q = async (sql: string, replacements: Record<string, unknown>, t: Transaction) =>
  sequelize.query(sql, { replacements, transaction: t, type: QueryTypes.SELECT }) as Promise<any[]>;

const exec = async (sql: string, replacements: Record<string, unknown>, t: Transaction): Promise<number> => {
  const [, meta] = (await sequelize.query(sql, { replacements, transaction: t })) as unknown as [unknown, unknown];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

const insertId = async (sql: string, replacements: Record<string, unknown>, t: Transaction) => {
  const [rows] = (await sequelize.query(`${sql} RETURNING id`, { replacements, transaction: t })) as unknown as [any[]];
  return Number(rows[0].id);
};

const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

const legacyMap = async (tabla: string, t: Transaction) => {
  const m = new Map<number, number>();
  for (const r of await q(`SELECT id, "legacyId" FROM "${tabla}" WHERE "legacyId" IS NOT NULL`, {}, t)) {
    m.set(Number(r.legacyId), Number(r.id));
  }
  return m;
};

const tableExists = async (tabla: string, t: Transaction) =>
  (await q(`SELECT 1 AS x FROM information_schema.tables WHERE table_name = :tabla`, { tabla }, t)).length > 0;

const emptyTabla = (): TablaSummary => ({ created: 0, updated: 0, unchanged: 0, deleted: 0, total: 0 });

type Ctx = {
  t: Transaction;
  apply: boolean;
  archivosDir: string | null;
  disco: IGestionArchivos;
  ops: E3FileOps;
  s: E3ImportSummary;
};

type ArchivoDecision = { set: false } | { set: true; archivo: string | null; nombre: string | null };

/** Qué archivo debe quedar en la fila (ver reglas arriba). */
const decidirArchivo = async (
  ctx: Ctx,
  quien: string,
  legacy: LegacyArchivo,
  actual: { archivo: string | null; nombre: string | null } | null,
): Promise<ArchivoDecision> => {
  if (!ctx.archivosDir) {
    if (legacy) ctx.s.archivos.withoutDir++;
    return { set: false };
  }
  if (!legacy) {
    if (actual?.archivo) {
      ctx.s.archivos.removed++;
      return { set: true, archivo: null, nombre: null };
    }
    return { set: false };
  }
  const tipo = legacy.tipo;
  if (!extensionPermitida(legacy)) {
    ctx.s.warnings.push(`${quien}: ${tipo} con extensión no permitida (.${legacy.ext}), no se importa`);
    return { set: false };
  }
  const origen = path.join(ctx.archivosDir, ARCHIVO_CONFIG[tipo].carpeta, legacy.origen);
  let buf: Buffer;
  try {
    const st = await fs.promises.lstat(origen);
    if (!st.isFile()) throw new Error("no es archivo");
    buf = await fs.promises.readFile(origen);
  } catch {
    ctx.s.archivos.missing++;
    ctx.s.warnings.push(`${quien}: falta el ${tipo} ${legacy.origen} en la copia de uploads (se deja como está)`);
    return { set: false };
  }
  if (buf.length > ARCHIVO_CONFIG[tipo].maxBytes) {
    ctx.s.warnings.push(`${quien}: el ${tipo} pesa más del máximo actual (${buf.length} bytes); se importa igual`);
  }
  if (!contenidoCoincide(buf, legacy.ext)) {
    ctx.s.warnings.push(`${quien}: el contenido del ${tipo} no coincide con .${legacy.ext}; se importa igual (se sirve con nosniff y sandbox)`);
  }
  const hash = sha256(buf);

  if (actual?.archivo) {
    const ub = await ctx.disco.ubicar(tipo, actual.archivo);
    if (ub && sha256(await fs.promises.readFile(ub.path)) === hash) {
      ctx.s.archivos.unchanged++;
      return { set: true, archivo: actual.archivo, nombre: legacy.nombre };
    }
  }

  let destino = nombreEnDiscoValido(tipo, legacy.origen) ? legacy.origen : nombreAleatorio(tipo, legacy.ext);
  const existente = await ctx.disco.ubicar(tipo, destino);
  if (existente && sha256(await fs.promises.readFile(existente.path)) !== hash) destino = nombreAleatorio(tipo, legacy.ext);
  else if (existente) {
    // Ya está en disco con el mismo contenido (corrida anterior interrumpida): se reutiliza.
    ctx.s.archivos.unchanged++;
    if (actual?.archivo && actual.archivo !== destino) ctx.ops.toDelete.push([tipo, actual.archivo]);
    return { set: true, archivo: destino, nombre: legacy.nombre };
  }
  if (ctx.apply) {
    await ctx.disco.guardar(tipo, destino, buf);
    ctx.ops.copied.push([tipo, destino]);
  }
  ctx.s.archivos.copied++;
  if (actual?.archivo && actual.archivo !== destino) ctx.ops.toDelete.push([tipo, actual.archivo]);
  return { set: true, archivo: destino, nombre: legacy.nombre };
};

type ColArchivo = { tipo: ArchivoTipo; archivo: string; nombre: string; ruta: string; nombreLegacy: string };

/**
 * Upsert genérico por legacyId: `row` son las columnas de datos; `cols` los adjuntos de la tabla.
 * Devuelve el id nuevo.
 */
const upsert = async (
  ctx: Ctx,
  tabla: string,
  legacyId: number,
  current: number | undefined,
  row: Record<string, unknown>,
  cols: ColArchivo[],
  legacyRow: Record<string, unknown>,
  quien: string,
  sum: TablaSummary,
): Promise<number> => {
  const keys = Object.keys(row);
  let actual: any = null;
  if (current !== undefined) {
    const sel = [...keys, ...cols.flatMap((c) => [c.archivo, c.nombre])]
      .map((k) => (k.startsWith("fecha") ? `to_char("${k}", 'YYYY-MM-DD') AS "${k}"` : `"${k}"`))
      .join(", ");
    actual = (await q(`SELECT ${sel} FROM "${tabla}" WHERE id = :id FOR UPDATE`, { id: current }, ctx.t))[0] ?? null;
  }
  const full: Record<string, unknown> = { ...row };
  for (const c of cols) {
    const d = await decidirArchivo(
      ctx,
      quien,
      legacyArchivo(c.tipo, legacyRow[c.ruta], legacyRow[c.nombreLegacy]),
      actual ? { archivo: actual[c.archivo] ?? null, nombre: actual[c.nombre] ?? null } : null,
    );
    if (d.set) {
      full[c.archivo] = d.archivo;
      full[c.nombre] = d.nombre;
    }
  }
  const now = new Date();
  const fkeys = Object.keys(full);
  if (current === undefined || !actual) {
    const id = await insertId(
      `INSERT INTO "${tabla}" (${fkeys.map((k) => `"${k}"`).join(", ")}, "legacyId", "createdAt", "updatedAt")
       VALUES (${fkeys.map((k) => `:${k}`).join(", ")}, :legacyId, :now, :now)`,
      { ...full, legacyId, now },
      ctx.t,
    );
    sum.created++;
    return id;
  }
  const norm = (v: unknown) => (v === undefined ? null : v);
  const changed = fkeys.some((k) => String(norm(actual[k])) !== String(norm(full[k])));
  if (!changed) {
    sum.unchanged++;
    return current;
  }
  await exec(
    `UPDATE "${tabla}" SET ${fkeys.map((k) => `"${k}" = :${k}`).join(", ")}, "updatedAt" = :now WHERE id = :id`,
    { ...full, id: current, now },
    ctx.t,
  );
  sum.updated++;
  return current;
};

/** Borra las filas importadas que gestión ya no tiene (y agenda sus archivos). */
const borrarFaltantes = async (
  ctx: Ctx,
  tabla: string,
  legacyIds: number[],
  cols: ColArchivo[],
  sum: TablaSummary,
  extraCond = "",
) => {
  const fileCols = cols.map((c) => `"${c.archivo}" AS "${c.tipo}"`);
  const [rows] = (await sequelize.query(
    `DELETE FROM "${tabla}" WHERE "legacyId" IS NOT NULL ${legacyIds.length ? `AND "legacyId" NOT IN (:ids)` : ""} ${extraCond}
     RETURNING id${fileCols.length ? `, ${fileCols.join(", ")}` : ""}`,
    { replacements: { ids: legacyIds }, transaction: ctx.t },
  )) as unknown as [any[]];
  sum.deleted += rows.length;
  for (const r of rows) {
    for (const c of cols) if (r[c.tipo]) ctx.ops.toDelete.push([c.tipo, r[c.tipo]]);
  }
};

const EMPRESA_COLS: ColArchivo[] = [
  { tipo: "logo", archivo: "logoArchivo", nombre: "logoNombre", ruta: "logo_ruta", nombreLegacy: "logo_nombre" },
  { tipo: "contrato", archivo: "contratoArchivo", nombre: "contratoNombre", ruta: "contrato_ruta", nombreLegacy: "contrato_nombre" },
];
const PASANTE_COLS: ColArchivo[] = [
  { tipo: "cv", archivo: "cvArchivo", nombre: "cvNombre", ruta: "cv_ruta", nombreLegacy: "cv_nombre" },
];
const PUBLICACION_COLS: ColArchivo[] = [
  { tipo: "flyer", archivo: "flyerArchivo", nombre: "flyerNombre", ruta: "flyer_ruta", nombreLegacy: "flyer_nombre" },
];

const validIds = (list: Array<{ id: unknown }>) => list.map((r) => legacyIdOf(r.id)).filter((n): n is number => n !== null);

const count = async (tabla: string, t: Transaction) => Number((await q(`SELECT COUNT(*) AS n FROM "${tabla}"`, {}, t))[0].n);

export const hasE3Data = (data: LegacyE3) => E3_KEYS.some((k) => Array.isArray(data[k]));

export const importE3 = async (
  data: LegacyE3,
  t: Transaction,
  opts: { apply: boolean; archivosDir?: string | null; disco: IGestionArchivos },
  ops: E3FileOps,
): Promise<E3ImportSummary> => {
  const s: E3ImportSummary = {
    archivos: { copied: 0, unchanged: 0, removed: 0, missing: 0, withoutDir: 0 },
    warnings: [],
  };
  if (!hasE3Data(data)) return s;
  const ctx: Ctx = { t, apply: opts.apply, archivosDir: opts.archivosDir ?? null, disco: opts.disco, ops, s };

  const tiposMap = (await tableExists("GestionTiposDonacion", t)) ? await legacyMap("GestionTiposDonacion", t) : new Map();
  const institutosMap = (await tableExists("GestionInstitutos", t)) ? await legacyMap("GestionInstitutos", t) : new Map();

  // 1. Pasantías que gestión ya no tiene (antes que pasantes y empresas, por las FK).
  if (Array.isArray(data.pasantias)) {
    s.pasantias = emptyTabla();
    await borrarFaltantes(ctx, "GestionPasantias", validIds(data.pasantias), [], s.pasantias);
  }

  // 2. Empresas.
  const empresaMap = await legacyMap("GestionEmpresas", t);
  if (Array.isArray(data.empresas)) {
    const sum = (s.empresas = emptyTabla());
    for (const e of data.empresas) {
      const legacyId = legacyIdOf(e.id);
      if (legacyId === null) {
        s.warnings.push(`empresa con id inválido omitida`);
        continue;
      }
      const { tipoDonacionPerdido, ...row } = mapEmpresa(e, tiposMap);
      if (tipoDonacionPerdido) s.warnings.push(`empresa #${legacyId}: su tipo de donación (#${e.tipo_donacion_id}) no está importado; queda sin tipo`);
      const id = await upsert(ctx, "GestionEmpresas", legacyId, empresaMap.get(legacyId), row, EMPRESA_COLS, e as any, `empresa #${legacyId}`, sum);
      empresaMap.set(legacyId, id);
    }
    await borrarFaltantes(
      ctx,
      "GestionEmpresas",
      validIds(data.empresas),
      EMPRESA_COLS,
      sum,
      `AND NOT EXISTS (SELECT 1 FROM "GestionPasantias" pa WHERE pa."empresaId" = "GestionEmpresas".id)`,
    );
  }

  // 3. Pasantes.
  const pasanteMap = await legacyMap("GestionPasantes", t);
  if (Array.isArray(data.pasantes)) {
    const sum = (s.pasantes = emptyTabla());
    for (const p of data.pasantes) {
      const legacyId = legacyIdOf(p.id);
      if (legacyId === null) {
        s.warnings.push(`pasante con id inválido omitido`);
        continue;
      }
      const { institutoPerdido, ...row } = mapPasante(p, institutosMap);
      if (institutoPerdido) s.warnings.push(`pasante #${legacyId}: su instituto (#${p.instituto_id}) no está importado; queda sin institución`);
      const id = await upsert(ctx, "GestionPasantes", legacyId, pasanteMap.get(legacyId), row, PASANTE_COLS, p as any, `pasante #${legacyId}`, sum);
      pasanteMap.set(legacyId, id);
    }
    await borrarFaltantes(
      ctx,
      "GestionPasantes",
      validIds(data.pasantes),
      PASANTE_COLS,
      sum,
      `AND NOT EXISTS (SELECT 1 FROM "GestionPasantias" pa WHERE pa."pasanteId" = "GestionPasantes".id)`,
    );
  }

  // 4. Pasantías.
  if (Array.isArray(data.pasantias)) {
    const sum = s.pasantias as TablaSummary;
    const pasantiaMap = await legacyMap("GestionPasantias", t);
    for (const p of data.pasantias) {
      const legacyId = legacyIdOf(p.id);
      const pasanteId = pasanteMap.get(legacyIdOf(p.pasante_id) ?? -1);
      const empresaId = empresaMap.get(legacyIdOf(p.empresa_id) ?? -1);
      const row = mapPasantia(p);
      if (legacyId === null || pasanteId === undefined || empresaId === undefined || !row.fechaInicio) {
        s.warnings.push(`pasantía #${p.id}: falta el pasante, la empresa o la fecha de inicio importados; omitida`);
        continue;
      }
      await upsert(
        ctx,
        "GestionPasantias",
        legacyId,
        pasantiaMap.get(legacyId),
        { pasanteId, empresaId, ...row },
        [],
        p as any,
        `pasantía #${legacyId}`,
        sum,
      );
    }
  }

  // 5. Publicaciones.
  if (Array.isArray(data.publicaciones)) {
    const sum = (s.publicaciones = emptyTabla());
    const pubMap = await legacyMap("GestionPublicaciones", t);
    for (const p of data.publicaciones) {
      const legacyId = legacyIdOf(p.id);
      const row = mapPublicacion(p);
      if (legacyId === null || !row.fechaPublicacion) {
        s.warnings.push(`publicación #${p.id}: id o fecha inválidos; omitida`);
        continue;
      }
      await upsert(ctx, "GestionPublicaciones", legacyId, pubMap.get(legacyId), row, PUBLICACION_COLS, p as any, `publicación #${legacyId}`, sum);
    }
    await borrarFaltantes(ctx, "GestionPublicaciones", validIds(data.publicaciones), PUBLICACION_COLS, sum);
  }

  // Avisar lo que no se pudo borrar por tener pasantías del panel.
  for (const [tabla, key, label] of [
    ["GestionEmpresas", "empresas", "empresa"],
    ["GestionPasantes", "pasantes", "pasante"],
  ] as const) {
    const list = data[key];
    if (!Array.isArray(list)) continue;
    const ids = validIds(list);
    const rest = await q(
      `SELECT "legacyId" FROM "${tabla}" WHERE "legacyId" IS NOT NULL ${ids.length ? `AND "legacyId" NOT IN (:ids)` : ""}`,
      { ids },
      t,
    );
    for (const r of rest) s.warnings.push(`${label} #${r.legacyId} ya no está en gestión pero tiene pasantías cargadas en el panel: no se borra`);
  }

  if (s.empresas) s.empresas.total = await count("GestionEmpresas", t);
  if (s.pasantes) s.pasantes.total = await count("GestionPasantes", t);
  if (s.pasantias) s.pasantias.total = await count("GestionPasantias", t);
  if (s.publicaciones) s.publicaciones.total = await count("GestionPublicaciones", t);
  return s;
};

/** Después de la transacción: si se confirmó, borra los reemplazados; si no, borra lo copiado. */
export const finishE3Files = async (disco: IGestionArchivos, ops: E3FileOps, committed: boolean) => {
  const list = committed ? ops.toDelete : ops.copied;
  const keep = committed ? new Set(ops.copied.map(([t, n]) => `${t}/${n}`)) : new Set<string>();
  for (const [tipo, archivo] of list) {
    if (!keep.has(`${tipo}/${archivo}`)) await disco.borrar(tipo, archivo);
  }
};
