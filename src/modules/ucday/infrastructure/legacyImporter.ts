import fs from "fs";
import path from "path";
import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { nombrePorContenido, validarImagen, IMAGEN_MAX_BYTES } from "../core/domain/archivos.js";
import { ENTIDADES, columnasDe, type Entidad, type EntidadKey } from "../core/domain/entidades.js";
import {
  convertirFila,
  fechaHoraAr,
  fechaLegacy,
  logoLegacy,
  planUsuariosUd,
  type ExistingAdminUd,
  type LegacyUsuarioUd,
} from "../core/legacyImport.js";
import { UcdayArchivosDisco } from "./ucdayArchivos.js";

/**
 * Aplica la importación del backoffice de Underc0de Day en UNA transacción. Sin `apply` hace todo
 * y al final la deshace (simulación con los conteos reales; no escribe archivos).
 *
 * - Edición: la del sistema viejo es "Underc0de Day 2026" (legacy_id 1), con la fecha de su
 *   configuración y vinculada al evento de la app si se indica y existe.
 * - Filas: el sistema viejo manda hasta el corte. Las importadas (legacy_id) se actualizan, las que
 *   el viejo ya no tiene se borran y el equipo de cada área importada se rehace. Lo creado desde el
 *   panel (legacy_id NULL) no se toca.
 * - Usuarios: ver planUsuariosUd. No manda emails ni notificaciones.
 * - Tareas, kanban y base de conocimiento quedan para el importador de E2 (el export los trae).
 */
export type LegacyUcday = {
  usuarios: LegacyUsuarioUd[];
  configuracion: Array<{ clave: string; valor: string | null }>;
  staff: any[];
  niveles_sponsoreo: any[];
  tipos_stand: any[];
  areas: any[];
  area_staff: Array<{ area_id: number | string; staff_id: number | string }>;
  empresas: any[];
  ingresos: any[];
  egresos: any[];
  asistentes: any[];
  [k: string]: unknown;
};

type Conteo = { created: number; updated: number; deleted: number; total: number };
export type UcdayImportSummary = {
  applied: boolean;
  edicion: { id: number; creada: boolean; nombre: string; fecha_evento: string | null; event_id: string | null };
  users: { created: number; linked: number; updated: number; unchanged: number; skipped: number };
  userDetails: string[];
  config: string[];
  tablas: Record<string, Conteo>;
  equipo: number;
  logos: { copiados: number; existentes: number; faltantes: number; invalidos: number; sinArchivos: boolean };
  warnings: string[];
};

class Rollback extends Error {}

const sel = (sql: string, replacements: Record<string, unknown>, transaction: Transaction) =>
  sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT }) as Promise<any[]>;
const exec = async (sql: string, replacements: Record<string, unknown>, transaction: Transaction) => {
  await sequelize.query(sql, { replacements, transaction });
};
const insertId = async (sql: string, replacements: Record<string, unknown>, transaction: Transaction) => {
  const [rows] = (await sequelize.query(`${sql} RETURNING id`, { replacements, transaction })) as unknown as [any[]];
  return Number(rows[0].id);
};
const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Orden de carga (las FK apuntan a tablas anteriores). */
const ORDEN: EntidadKey[] = ["staff", "niveles_sponsoreo", "tipos_stand", "areas", "empresas", "ingresos", "egresos", "asistentes"];
const TABLA: Record<EntidadKey, string> = {
  staff: "ucday_staff",
  niveles_sponsoreo: "ucday_niveles_sponsoreo",
  tipos_stand: "ucday_tipos_stand",
  areas: "ucday_areas",
  empresas: "ucday_empresas",
  ingresos: "ucday_ingresos",
  egresos: "ucday_egresos",
  asistentes: "ucday_asistentes",
} as Record<EntidadKey, string>;

const DOLAR_CLAVES = ["dolar_modo", "dolar_tipo", "cotizacion_dolar", "dolar_actualizado", "dolar_ultimo_intento"];

export const runUcdayImport = async (
  data: LegacyUcday,
  opts: { apply: boolean; syncPasswords: boolean; archivosDir: string | null; eventId?: string | null; edicionNombre?: string; anio?: number },
): Promise<UcdayImportSummary> => {
  const s: UcdayImportSummary = {
    applied: false,
    edicion: { id: 0, creada: false, nombre: "", fecha_evento: null, event_id: null },
    users: { created: 0, linked: 0, updated: 0, unchanged: 0, skipped: 0 },
    userDetails: [],
    config: [],
    tablas: {},
    equipo: 0,
    logos: { copiados: 0, existentes: 0, faltantes: 0, invalidos: 0, sinArchivos: !opts.archivosDir },
    warnings: [],
  };
  const archivos = UcdayArchivosDisco();
  const pendientes: Array<{ archivo: string; buffer: Buffer }> = [];

  try {
    await sequelize.transaction(async (t) => {
      const now = new Date();
      const cfg = new Map((data.configuracion ?? []).map((r) => [String(r.clave), r.valor === null ? null : String(r.valor)]));

      /* ---------- Usuarios ---------- */
      const existing = (
        await sel(`SELECT id, email, rol::text AS rol, status, "accesoUcday", "ucdayLegacyId" FROM "AdminUsers"`, {}, t)
      ).map(
        (r): ExistingAdminUd => ({
          id: Number(r.id),
          email: String(r.email ?? ""),
          rol: r.rol,
          status: r.status !== false,
          accesoUcday: r.accesoUcday === true,
          ucdayLegacyId: r.ucdayLegacyId === null ? null : Number(r.ucdayLegacyId),
        }),
      );
      for (const a of planUsuariosUd(data.usuarios ?? [], existing, { syncPasswords: opts.syncPasswords })) {
        const who = `usuario #${a.legacy.id} (${String(a.legacy.nombre ?? "").trim().slice(0, 40)})`;
        if (a.kind === "skip") {
          s.users.skipped++;
          s.userDetails.push(`omitido ${who}: ${a.reason}`);
          continue;
        }
        if (a.kind === "create") {
          const creado = fechaHoraAr(a.legacy.creado_en);
          const id = await insertId(
            `INSERT INTO "AdminUsers" (name, email, password, rol, status, "accesoUcday", "ucdayLegacyId", "createdAt", "updatedAt")
             VALUES (:name, :email, :password, 'UcDay', :status, false, :legacyId, :created, :now)`,
            {
              name: String(a.legacy.nombre ?? "").trim().slice(0, 100) || a.email.split("@")[0],
              email: a.email,
              password: a.passwordHash,
              status: a.status,
              legacyId: Number(a.legacy.id),
              created: creado ? new Date(creado) : now,
              now,
            },
            t,
          );
          s.users.created++;
          s.userDetails.push(`creado ${who} → AdminUsers #${id} rol UcDay${a.status ? "" : " (inactivo)"}`);
          continue;
        }
        const sets: string[] = [];
        const rep: Record<string, unknown> = { id: a.adminId, now };
        if (a.changes.ucdayLegacyId !== undefined) (sets.push(`"ucdayLegacyId" = :legacyId`), (rep.legacyId = a.changes.ucdayLegacyId));
        if (a.changes.accesoUcday !== undefined) (sets.push(`"accesoUcday" = :acceso`), (rep.acceso = a.changes.accesoUcday));
        // Con lista de permisos propia, el acceso a Underc0de Day es el permiso "ucday" (accesoUcday es su espejo).
        if (a.changes.accesoUcday === true)
          sets.push(`permisos = CASE WHEN permisos IS NULL THEN NULL WHEN permisos = '' THEN 'ucday' ELSE permisos || ',ucday' END`);
        if (a.changes.status !== undefined) (sets.push(`status = :status`), (rep.status = a.changes.status));
        if (a.changes.password !== undefined) (sets.push(`password = :password`), (rep.password = a.changes.password));
        if (!sets.length) {
          s.users.unchanged++;
          continue;
        }
        await exec(`UPDATE "AdminUsers" SET ${sets.join(", ")}, "updatedAt" = :now WHERE id = :id`, rep, t);
        const what = Object.keys(a.changes).map((k) => (k === "password" ? "contraseña" : k)).join(", ");
        if (a.changes.ucdayLegacyId !== undefined) {
          s.users.linked++;
          s.userDetails.push(`vinculado ${who} → AdminUsers #${a.adminId}${a.merged ? " (conserva su rol y contraseña)" : ""}: ${what}`);
        } else {
          s.users.updated++;
          s.userDetails.push(`actualizado ${who} → AdminUsers #${a.adminId}: ${what}`);
        }
      }

      /* ---------- Edición ---------- */
      const fecha = fechaLegacy(cfg.get("fecha_evento"));
      const nombre = (opts.edicionNombre ?? "").trim() || `${String(cfg.get("nombre_evento") ?? "").trim() || "Underc0de Day"} ${opts.anio ?? (fecha ? fecha.slice(0, 4) : "2026")}`;
      const anio = opts.anio ?? (fecha ? Number(fecha.slice(0, 4)) : 2026);
      let eventId: string | null = null;
      if (opts.eventId) {
        const ev = await sel(`SELECT id FROM "Events" WHERE id = :id AND "deletedAt" IS NULL`, { id: opts.eventId }, t);
        if (ev.length) eventId = opts.eventId;
        else s.warnings.push(`El evento ${opts.eventId} no existe: la edición queda sin vincular.`);
      }
      const prev = await sel(
        `SELECT id, nombre, to_char(fecha_evento, 'YYYY-MM-DD') AS fecha_evento, event_id FROM ucday_ediciones WHERE legacy_id = 1`,
        {},
        t,
      );
      let edId: number;
      if (prev.length) {
        edId = Number(prev[0].id);
        // La edición ya existe: NO se toca. Nombre, fecha y evento vinculado se corrigen en el panel
        // (ej.: el evento se reprogramó del 12/09 al 12/10) y re-ejecutar el import en el corte no
        // puede pisarlos con lo del sistema viejo.
        if (fecha && fecha !== prev[0].fecha_evento) {
          s.warnings.push(`El sistema viejo tiene fecha ${fecha}; la edición conserva ${prev[0].fecha_evento ?? "(sin fecha)"} (no se pisa).`);
        }
        s.edicion = { id: edId, creada: false, nombre: prev[0].nombre, fecha_evento: prev[0].fecha_evento ?? null, event_id: prev[0].event_id ?? null };
      } else {
        edId = await insertId(
          `INSERT INTO ucday_ediciones (nombre, anio, fecha_evento, event_id, legacy_id, created_at, updated_at)
           VALUES (:nombre, :anio, :fecha, :ev, 1, :now, :now)`,
          { nombre: nombre.slice(0, 120), anio, fecha, ev: eventId, now },
          t,
        );
        s.edicion = { id: edId, creada: true, nombre, fecha_evento: fecha, event_id: eventId };
      }

      /* ---------- Configuración global (dólar) ---------- */
      for (const k of DOLAR_CLAVES) {
        if (!cfg.has(k)) continue;
        let v = cfg.get(k) ?? null;
        if (k === "dolar_actualizado" || k === "dolar_ultimo_intento") v = fechaHoraAr(v) ?? "";
        if (k === "dolar_modo") v = v === "auto" ? "auto" : "manual";
        const upd = await sel(`UPDATE ucday_config SET valor = :v, updated_at = :now WHERE clave = :k RETURNING clave`, { v, k, now }, t);
        if (!upd.length) await exec(`INSERT INTO ucday_config (clave, valor, updated_at) VALUES (:k, :v, :now)`, { k, v, now }, t);
        s.config.push(`${k} = ${v === "" ? "(vacío)" : v}`);
      }

      /* ---------- Filas ---------- */
      const mapas: Partial<Record<EntidadKey, Map<number, number>>> = {};
      const fkMap = (rel: EntidadKey, legacy: unknown, ctx: string): number | null => {
        if (legacy === null || legacy === undefined || legacy === "" || Number(legacy) === 0) return null;
        const id = mapas[rel]?.get(Number(legacy));
        if (id === undefined) {
          s.warnings.push(`${ctx}: apunta a ${rel} #${legacy}, que no existe (queda vacío).`);
          return null;
        }
        return id;
      };

      for (const key of ORDEN) {
        const e: Entidad = ENTIDADES[key];
        const tabla = TABLA[key];
        const filas: any[] = Array.isArray((data as any)[key]) ? (data as any)[key] : [];
        const c: Conteo = { created: 0, updated: 0, deleted: 0, total: filas.length };
        const existentes = new Map<number, number>(
          (await sel(`SELECT id, legacy_id FROM ${tabla} WHERE legacy_id IS NOT NULL`, {}, t)).map((r) => [Number(r.legacy_id), Number(r.id)]),
        );
        const mapa = new Map<number, number>();
        mapas[key] = mapa;
        const vistos = new Set<number>();
        const fks = columnasDe(e).filter((f) => f.type === "fk");
        for (const row of filas) {
          const legacyId = Number(row.id);
          if (!Number.isSafeInteger(legacyId) || legacyId <= 0) {
            s.warnings.push(`${key}: fila sin id válido, omitida.`);
            continue;
          }
          vistos.add(legacyId);
          const ctx = `${key} #${legacyId}`;
          const { columnas, avisos } = convertirFila(e, row);
          for (const a of avisos) s.warnings.push(`${ctx}: ${a}`);
          for (const f of fks) {
            const v = fkMap(f.rel as EntidadKey, row[f.name], ctx);
            if (v === null && f.required) {
              s.warnings.push(`${ctx}: «${f.label}» es obligatorio y no se encontró: fila omitida.`);
              columnas.__omitir = true;
            }
            columnas[f.name] = v;
          }
          if (columnas.__omitir) continue;
          if (key === "empresas") {
            columnas.tipo_stand_id = fkMap("tipos_stand", row.tipo_stand_id, ctx);
            const logo = await prepararLogo(row.logo, opts.archivosDir, s, ctx);
            if (logo) {
              columnas.logo_archivo = logo.archivo;
              columnas.logo_nombre = logo.nombre;
              if (logo.buffer) pendientes.push({ archivo: logo.archivo, buffer: logo.buffer });
            } else if (opts.archivosDir) {
              columnas.logo_archivo = null;
              columnas.logo_nombre = null;
            }
          }
          const cols = Object.keys(columnas);
          const rep: Record<string, unknown> = { now, ed: edId, legacyId };
          cols.forEach((k, i) => (rep[`c${i}`] = columnas[k]));
          const prevId = existentes.get(legacyId);
          if (prevId !== undefined) {
            await exec(
              `UPDATE ${tabla} SET ${cols.map((k, i) => `${qi(k)} = :c${i}`).join(", ")}, edicion_id = :ed, updated_at = :now WHERE id = :id`,
              { ...rep, id: prevId },
              t,
            );
            mapa.set(legacyId, prevId);
            c.updated++;
          } else {
            const id = await insertId(
              `INSERT INTO ${tabla} (${cols.map(qi).join(", ")}, edicion_id, legacy_id, created_at, updated_at)
               VALUES (${cols.map((_, i) => `:c${i}`).join(", ")}, :ed, :legacyId, :now, :now)`,
              rep,
              t,
            );
            mapa.set(legacyId, id);
            c.created++;
          }
        }
        // Lo que el viejo ya no tiene (solo filas importadas; lo creado en el panel no se toca).
        const sobran = [...existentes.entries()].filter(([l]) => !vistos.has(l)).map(([, id]) => id);
        if (sobran.length) {
          await exec(`DELETE FROM ${tabla} WHERE id IN (:ids)`, { ids: sobran }, t);
          c.deleted = sobran.length;
        }
        s.tablas[key] = c;

        if (key === "areas") {
          // Equipo de cada área importada: se rehace con lo del viejo.
          const areasImp = [...mapa.values()];
          if (areasImp.length) await exec(`DELETE FROM ucday_area_staff WHERE area_id IN (:ids)`, { ids: areasImp }, t);
          const pares = new Set<string>();
          for (const v of data.area_staff ?? []) {
            const a = mapa.get(Number(v.area_id));
            const st = mapas.staff?.get(Number(v.staff_id));
            if (a === undefined || st === undefined) {
              s.warnings.push(`area_staff ${v.area_id}↔${v.staff_id}: área o persona inexistente, omitido.`);
              continue;
            }
            if (pares.has(`${a}:${st}`)) continue;
            pares.add(`${a}:${st}`);
            await exec(`INSERT INTO ucday_area_staff (area_id, staff_id) VALUES (:a, :st)`, { a, st }, t);
          }
          s.equipo = pares.size;
        }
      }

      if (!opts.apply) throw new Rollback();
      // Logos: se escriben antes del commit (nombre por contenido: repetir no duplica).
      for (const p of pendientes) await archivos.guardar("logo", p.archivo, p.buffer);
    });
    s.applied = true;
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return s;
};

const prepararLogo = async (
  raw: unknown,
  dir: string | null,
  s: UcdayImportSummary,
  ctx: string,
): Promise<{ archivo: string; nombre: string; buffer: Buffer | null } | null> => {
  if (raw === null || raw === undefined || String(raw).trim() === "") return null;
  if (!dir) return null;
  const nombre = logoLegacy(raw);
  if (!nombre) {
    s.logos.invalidos++;
    s.warnings.push(`${ctx}: ruta de logo no válida, se omite.`);
    return null;
  }
  const ruta = path.join(dir, "logos", nombre);
  let st: fs.Stats;
  try {
    st = await fs.promises.lstat(ruta);
  } catch {
    s.logos.faltantes++;
    s.warnings.push(`${ctx}: no está el archivo del logo (${nombre}).`);
    return null;
  }
  if (!st.isFile() || st.size > IMAGEN_MAX_BYTES) {
    s.logos.invalidos++;
    s.warnings.push(`${ctx}: el logo no es un archivo válido o supera 3 MB.`);
    return null;
  }
  const buffer = await fs.promises.readFile(ruta);
  let img;
  try {
    img = validarImagen({ originalname: nombre, size: buffer.length, buffer }, "Logo");
  } catch {
    s.logos.invalidos++;
    s.warnings.push(`${ctx}: el logo no es una imagen JPG/PNG/GIF/WEBP.`);
    return null;
  }
  const archivo = nombrePorContenido("logo", img.ext, img.buffer);
  s.logos.copiados++;
  return { archivo, nombre, buffer: img.buffer };
};
