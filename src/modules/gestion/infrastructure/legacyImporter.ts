import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { placeholderEmailFor } from "../../adminUsers/core/domain/adminUserInput.js";
import {
  cleanDate,
  cleanEstado,
  cleanText,
  planUserImport,
  type ExistingAdmin,
  type LegacyExport,
} from "../core/legacyImport.js";
import type { LegacyCatalogos } from "../core/catalogosImport.js";
import { importCatalogos, type CatalogosImportSummary } from "./catalogosImporter.js";
import type { LegacyE3 } from "../core/legacyImportE3.js";
import { GestionArchivosDisco } from "./gestionArchivos.js";
import { finishE3Files, importE3, type E3FileOps, type E3ImportSummary } from "./legacyImporterE3.js";
import type { LegacyE4 } from "../core/legacyImportE4.js";
import { importE4, type E4ImportSummary } from "./legacyImporterE4.js";

/**
 * Aplica la importación de gestión (ver core/legacyImport.ts) en UNA transacción.
 * Sin `apply`, hace todo y al final la deshace (simulación con los conteos reales).
 *
 * Usuarios: ver planUserImport. Staff y áreas: el sistema viejo manda hasta el corte. Las filas
 * importadas (legacyId) se actualizan con sus datos, las que gestión ya no tiene se borran y los
 * vínculos staff↔área entre filas importadas se rehacen. Lo creado desde el panel (legacyId NULL)
 * no se toca. No manda emails ni notificaciones.
 */
export type ImportSummary = {
  applied: boolean;
  users: { created: number; merged: number; linked: number; updated: number; unchanged: number; skipped: number };
  userDetails: string[];
  staff: { created: number; updated: number; deleted: number; total: number };
  areas: { created: number; updated: number; deleted: number; total: number };
  links: number;
  /** Institutos, tipos de donación, proveedores, speakers y merchandising (las listas que traiga el export). */
  catalogos: CatalogosImportSummary;
  /** Empresas, pasantes, pasantías, publicaciones y sus adjuntos (si el export los trae). */
  e3: E3ImportSummary;
  /** Eventos y sus asignaciones de staff, merchandising y speakers (si el export los trae). */
  e4: E4ImportSummary;
};

class Rollback extends Error {}

const q = async (sql: string, replacements: Record<string, unknown>, transaction: Transaction) =>
  sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT }) as Promise<any[]>;

/** UPDATE / DELETE / INSERT: devuelve las filas afectadas (rowCount de pg). */
const exec = async (sql: string, replacements: Record<string, unknown>, transaction: Transaction): Promise<number> => {
  const [, meta] = (await sequelize.query(sql, { replacements, transaction })) as unknown as [unknown, unknown];
  // Sequelize devuelve el resultado de pg (con rowCount) o, para INSERT, directamente el número.
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

const insertReturningId = async (sql: string, replacements: Record<string, unknown>, transaction: Transaction) => {
  const [rows] = (await sequelize.query(`${sql} RETURNING id`, { replacements, transaction })) as unknown as [any[]];
  return Number(rows[0].id);
};

const importUsers = async (data: LegacyExport, opts: { syncPasswords: boolean }, t: Transaction, s: ImportSummary) => {
  const existing = (
    await q(`SELECT id, name, email, username, rol::text AS rol, status, "gestionLegacyId" FROM "AdminUsers"`, {}, t)
  ).map(
    (r): ExistingAdmin => ({
      id: Number(r.id),
      name: r.name,
      email: r.email,
      username: r.username ?? null,
      rol: r.rol,
      status: r.status !== false,
      gestionLegacyId: r.gestionLegacyId === null ? null : Number(r.gestionLegacyId),
    }),
  );
  const now = new Date();
  for (const action of planUserImport(data.usuarios ?? [], existing, opts)) {
    const who = `${action.legacy.usuario} (gestión #${action.legacy.id})`;
    if (action.kind === "skip") {
      s.users.skipped++;
      s.userDetails.push(`omitido ${who}: ${action.reason}`);
      continue;
    }
    if (action.kind === "create") {
      const email = placeholderEmailFor(String(action.legacy.usuario));
      const taken = await q(`SELECT id FROM "AdminUsers" WHERE email = :email`, { email }, t);
      if (taken.length) {
        s.users.skipped++;
        s.userDetails.push(`omitido ${who}: el email reservado ya existe`);
        continue;
      }
      const created = cleanDate(action.legacy.creado_en) ? new Date(String(action.legacy.creado_en).replace(" ", "T") + "-03:00") : now;
      const id = await insertReturningId(
        `INSERT INTO "AdminUsers" (name, email, username, password, rol, status, "gestionLegacyId", "createdAt", "updatedAt")
         VALUES (:name, :email, :username, :password, :rol, :status, :legacyId, :created, :now)`,
        {
          name: String(action.legacy.nombre).trim().slice(0, 100),
          email,
          username: String(action.legacy.usuario).trim(),
          password: action.passwordHash,
          rol: action.rol,
          status: action.status,
          legacyId: Number(action.legacy.id),
          created: Number.isNaN(created.getTime()) ? now : created,
          now,
        },
        t,
      );
      s.users.created++;
      s.userDetails.push(`creado ${who} → AdminUsers #${id} rol ${action.rol}${action.status ? "" : " (inactivo)"}`);
      continue;
    }
    const sets: string[] = [];
    const rep: Record<string, unknown> = { id: action.adminId, now };
    if (action.changes.username !== undefined) {
      sets.push(`username = :username`);
      rep.username = action.changes.username;
    }
    if (action.changes.gestionLegacyId !== undefined) {
      sets.push(`"gestionLegacyId" = :legacyId`);
      rep.legacyId = action.changes.gestionLegacyId;
    }
    if (action.changes.status !== undefined) {
      sets.push(`status = :status`);
      rep.status = action.changes.status;
    }
    if (action.changes.password !== undefined) {
      sets.push(`password = :password`);
      rep.password = action.changes.password;
    }
    if (!sets.length) {
      s.users.unchanged++;
      continue;
    }
    await exec(`UPDATE "AdminUsers" SET ${sets.join(", ")}, "updatedAt" = :now WHERE id = :id`, rep, t);
    const what = Object.keys(action.changes).filter((k) => k !== "password").join(", ") +
      (action.changes.password ? (Object.keys(action.changes).length > 1 ? ", contraseña" : "contraseña") : "");
    if (action.changes.gestionLegacyId !== undefined && action.merged) {
      s.users.merged++;
      s.userDetails.push(`fusionado ${who} → AdminUsers #${action.adminId} (conserva rol y contraseña del panel)`);
    } else if (action.changes.gestionLegacyId !== undefined) {
      s.users.linked++;
      s.userDetails.push(`vinculado ${who} → AdminUsers #${action.adminId}`);
    } else {
      s.users.updated++;
      s.userDetails.push(`actualizado ${who} → AdminUsers #${action.adminId}: ${what}`);
    }
  }
};

const ids = (list: Array<{ id: number | string }>) => list.map((r) => Number(r.id)).filter((n) => Number.isSafeInteger(n) && n > 0);

const importStaffAndAreas = async (data: LegacyExport, t: Transaction, s: ImportSummary) => {
  const now = new Date();
  const staffMap = new Map<number, number>();
  for (const r of await q(`SELECT id, "legacyId" FROM "GestionStaff" WHERE "legacyId" IS NOT NULL`, {}, t)) {
    staffMap.set(Number(r.legacyId), Number(r.id));
  }
  for (const st of data.staff ?? []) {
    const legacyId = Number(st.id);
    const row = {
      nombreApellido: String(cleanText(st.nombre_apellido) ?? "").slice(0, 150),
      telefono: String(cleanText(st.telefono) ?? "").slice(0, 50),
      email: cleanText(st.email),
      fechaNacimiento: cleanDate(st.fecha_nacimiento),
      estado: cleanEstado(st.estado),
      now,
    };
    const current = staffMap.get(legacyId);
    if (current === undefined) {
      const id = await insertReturningId(
        `INSERT INTO "GestionStaff" ("nombreApellido", telefono, email, "fechaNacimiento", estado, "legacyId", "createdAt", "updatedAt")
         VALUES (:nombreApellido, :telefono, :email, :fechaNacimiento, :estado, :legacyId, :now, :now)`,
        { ...row, legacyId },
        t,
      );
      staffMap.set(legacyId, id);
      s.staff.created++;
    } else {
      s.staff.updated += await exec(
        `UPDATE "GestionStaff" SET "nombreApellido" = :nombreApellido, telefono = :telefono, email = :email,
            "fechaNacimiento" = :fechaNacimiento, estado = :estado, "updatedAt" = :now
          WHERE id = :id AND ("nombreApellido" IS DISTINCT FROM :nombreApellido OR telefono IS DISTINCT FROM :telefono
            OR email IS DISTINCT FROM :email OR "fechaNacimiento" IS DISTINCT FROM CAST(:fechaNacimiento AS date)
            OR estado IS DISTINCT FROM :estado)`,
        { ...row, id: current },
        t,
      );
    }
  }
  const legacyStaffIds = ids(data.staff ?? []);
  s.staff.deleted = await exec(
    `DELETE FROM "GestionStaff" WHERE "legacyId" IS NOT NULL ${legacyStaffIds.length ? `AND "legacyId" NOT IN (:ids)` : ""}`,
    { ids: legacyStaffIds },
    t,
  );

  const areaMap = new Map<number, number>();
  for (const r of await q(`SELECT id, "legacyId" FROM "GestionAreas" WHERE "legacyId" IS NOT NULL`, {}, t)) {
    areaMap.set(Number(r.legacyId), Number(r.id));
  }
  for (const a of data.areas ?? []) {
    const legacyId = Number(a.id);
    const encargadoLegacy = a.encargado_id === null || a.encargado_id === undefined ? null : Number(a.encargado_id);
    const row = {
      nombre: String(cleanText(a.nombre) ?? "").slice(0, 100),
      encargadoId: encargadoLegacy === null ? null : staffMap.get(encargadoLegacy) ?? null,
      now,
    };
    const current = areaMap.get(legacyId);
    if (current === undefined) {
      const id = await insertReturningId(
        `INSERT INTO "GestionAreas" (nombre, "encargadoId", "legacyId", "createdAt", "updatedAt")
         VALUES (:nombre, :encargadoId, :legacyId, :now, :now)`,
        { ...row, legacyId },
        t,
      );
      areaMap.set(legacyId, id);
      s.areas.created++;
    } else {
      s.areas.updated += await exec(
        `UPDATE "GestionAreas" SET nombre = :nombre, "encargadoId" = :encargadoId, "updatedAt" = :now
          WHERE id = :id AND (nombre IS DISTINCT FROM :nombre OR "encargadoId" IS DISTINCT FROM CAST(:encargadoId AS integer))`,
        { ...row, id: current },
        t,
      );
    }
  }
  const legacyAreaIds = ids(data.areas ?? []);
  s.areas.deleted = await exec(
    `DELETE FROM "GestionAreas" WHERE "legacyId" IS NOT NULL ${legacyAreaIds.length ? `AND "legacyId" NOT IN (:ids)` : ""}`,
    { ids: legacyAreaIds },
    t,
  );

  // Vínculos entre filas importadas: se rehacen con los de gestión.
  await exec(
    `DELETE FROM "GestionStaffAreas" WHERE "staffId" IN (SELECT id FROM "GestionStaff" WHERE "legacyId" IS NOT NULL)
       AND "areaId" IN (SELECT id FROM "GestionAreas" WHERE "legacyId" IS NOT NULL)`,
    {},
    t,
  );
  const seen = new Set<string>();
  for (const l of data.staff_area ?? []) {
    const staffId = staffMap.get(Number(l.staff_id));
    const areaId = areaMap.get(Number(l.area_id));
    if (staffId === undefined || areaId === undefined) continue;
    const key = `${staffId}:${areaId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await exec(
      `INSERT INTO "GestionStaffAreas" ("staffId", "areaId", "createdAt")
       SELECT :staffId, :areaId, :now WHERE NOT EXISTS (
         SELECT 1 FROM "GestionStaffAreas" WHERE "staffId" = :staffId AND "areaId" = :areaId)`,
      { staffId, areaId, now },
      t,
    );
    s.links++;
  }
  s.staff.total = Number((await q(`SELECT COUNT(*) AS n FROM "GestionStaff"`, {}, t))[0].n);
  s.areas.total = Number((await q(`SELECT COUNT(*) AS n FROM "GestionAreas"`, {}, t))[0].n);
};

export const runLegacyImport = async (
  data: LegacyExport & LegacyCatalogos & LegacyE3 & LegacyE4,
  opts: { apply: boolean; syncPasswords?: boolean; archivosDir?: string | null },
): Promise<ImportSummary> => {
  const summary: ImportSummary = {
    applied: false,
    users: { created: 0, merged: 0, linked: 0, updated: 0, unchanged: 0, skipped: 0 },
    userDetails: [],
    staff: { created: 0, updated: 0, deleted: 0, total: 0 },
    areas: { created: 0, updated: 0, deleted: 0, total: 0 },
    links: 0,
    catalogos: {},
    e3: { archivos: { copied: 0, unchanged: 0, removed: 0, missing: 0, withoutDir: 0 }, warnings: [] },
    e4: { warnings: [] },
  };
  const disco = GestionArchivosDisco();
  const fileOps: E3FileOps = { copied: [], toDelete: [] };
  try {
    await sequelize.transaction(async (t) => {
      await importUsers(data, { syncPasswords: !!opts.syncPasswords }, t, summary);
      await importStaffAndAreas(data, t, summary);
      summary.catalogos = await importCatalogos(data, t);
      summary.e3 = await importE3(data, t, { apply: opts.apply, archivosDir: opts.archivosDir, disco }, fileOps);
      // Después de staff y catálogos: las asignaciones apuntan a staff, merchandising y speakers importados.
      summary.e4 = await importE4(data, t);
      if (!opts.apply) throw new Rollback();
    });
    summary.applied = true;
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  } finally {
    // Confirmada: se borran los adjuntos reemplazados. Si no: se borran los recién copiados.
    await finishE3Files(disco, fileOps, summary.applied);
  }
  return summary;
};
