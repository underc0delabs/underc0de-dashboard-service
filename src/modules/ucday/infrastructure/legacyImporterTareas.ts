import crypto from "crypto";
import fs from "fs";
import path from "path";
import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { PRIORIDADES, validYmd } from "../core/domain/tareasInput.js";
import { nombreEnDiscoValido, tipoDeImagen, IMAGEN_MAX_BYTES } from "../core/domain/tareaImagenes.js";
import { kbLen, KB_TEXTO_MAX } from "../core/domain/kbExtraer.js";

/**
 * Importación (re-ejecutable hasta el corte) del kanban y la base de conocimiento del backoffice
 * de Underc0de Day: tareas_columnas, tareas, tarea_comentarios, tarea_imagenes, kb_archivos y
 * configuracion.kb_texto. Corre dentro de la transacción de scripts/ucday-importar-e2.mjs.
 *
 * - Filas importadas (legacy_id): se crean o actualizan con los datos del sistema viejo; las que el
 *   sistema viejo ya no tiene se borran. Lo creado desde el panel (legacy_id NULL) no se toca.
 * - Si la edición ya tenía las columnas iniciales creadas por el panel (vacías, sin legacy_id) y el
 *   viejo tiene una con el mismo nombre, se adopta esa columna en vez de duplicarla.
 * - responsable_id → ucday_staff por legacy_id (importado antes por E1); si no está, sin asignar.
 * - Imágenes: solo con `tareasDir` (copia de uploads/tareas). Se validan por contenido y se guardan
 *   como tarea_<sha256(legacy_id + contenido)[0:20]>.<ext> en <UCDAY_FILES_DIR>/tareas.
 * - kb_texto: se copia a ucday_kb_textos de la edición (pisa el texto del panel: hasta el corte el
 *   sistema viejo es la fuente).
 */
export type LegacyTareasData = {
  tareas_columnas?: any[];
  tareas?: any[];
  tarea_comentarios?: any[];
  tarea_imagenes?: any[];
  kb_archivos?: any[];
  configuracion?: any[];
};

export type Conteo = { created: number; updated: number; deleted: number; total: number };
export type TareasImportSummary = {
  columnas?: Conteo;
  tareas?: Conteo;
  comentarios?: Conteo;
  imagenes?: Conteo & { copiadas: number; faltantes: number };
  kbArchivos?: Conteo;
  kbTexto?: { chars: number } | null;
  warnings: string[];
};

const q = (sql: string, replacements: Record<string, unknown>, t: Transaction) =>
  sequelize.query(sql, { replacements, transaction: t, type: QueryTypes.SELECT }) as Promise<any[]>;
const exec = async (sql: string, replacements: Record<string, unknown>, t: Transaction): Promise<number> => {
  const [, meta] = (await sequelize.query(sql, { replacements, transaction: t })) as unknown as [unknown, unknown];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};
const insertId = async (sql: string, replacements: Record<string, unknown>, t: Transaction) => {
  const [rows] = (await sequelize.query(`${sql} RETURNING id`, { replacements, transaction: t })) as unknown as [any[]];
  return Number(rows[0].id);
};

const legacyId = (r: any): number | null => {
  const n = Number(r?.id);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const txt = (v: unknown, max: number): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\u0000/g, "").trim();
  if (s === "") return null;
  const c = Array.from(s);
  return c.length > max ? c.slice(0, max).join("") : s;
};
/** DATETIME de MySQL (hora de Argentina) → instante. */
const fechaAr = (v: unknown): Date | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(v ?? ""));
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 3, +m[5], +m[6]));
};

const mapa = async (tabla: string, t: Transaction) => {
  const m = new Map<number, number>();
  for (const r of await q(`SELECT id, legacy_id FROM ${tabla} WHERE legacy_id IS NOT NULL`, {}, t)) m.set(Number(r.legacy_id), Number(r.id));
  return m;
};

const borrarAusentes = async (tabla: string, presentes: number[], extraWhere: string, repl: Record<string, unknown>, t: Transaction) => {
  const ids = presentes.length ? presentes : [-1];
  return exec(`DELETE FROM ${tabla} WHERE legacy_id IS NOT NULL AND legacy_id NOT IN (:ids) ${extraWhere}`, { ids, ...repl }, t);
};

export const importarTareasLegacy = async (
  data: LegacyTareasData,
  edicionId: number,
  t: Transaction,
  opts: { tareasDir?: string | null; filesDir: string; apply: boolean },
): Promise<TareasImportSummary> => {
  const out: TareasImportSummary = { warnings: [] };
  const ed = { ed: edicionId };

  /* Columnas */
  if (Array.isArray(data.tareas_columnas)) {
    const c: Conteo = { created: 0, updated: 0, deleted: 0, total: data.tareas_columnas.length };
    const existentes = await mapa("ucday_tareas_columnas", t);
    const presentes: number[] = [];
    for (const r of data.tareas_columnas) {
      const lid = legacyId(r);
      const nombre = txt(r.nombre, 80);
      if (lid === null || !nombre) {
        out.warnings.push(`Columna sin id o nombre: ${JSON.stringify(r).slice(0, 80)}`);
        continue;
      }
      presentes.push(lid);
      const orden = Number.isSafeInteger(Number(r.orden)) ? Number(r.orden) : 0;
      const id = existentes.get(lid);
      if (id) {
        await exec(`UPDATE ucday_tareas_columnas SET nombre = :nombre, orden = :orden, updated_at = now() WHERE id = :id`, { id, nombre, orden }, t);
        c.updated++;
        continue;
      }
      // Adopta una columna inicial vacía con el mismo nombre (creada al abrir el tablero antes de importar).
      const adoptable = (
        await q(
          `SELECT c.id FROM ucday_tareas_columnas c WHERE c.edicion_id = :ed AND c.legacy_id IS NULL AND c.nombre = :nombre
              AND NOT EXISTS (SELECT 1 FROM ucday_tareas x WHERE x.columna_id = c.id) ORDER BY c.id LIMIT 1`,
          { ...ed, nombre },
          t,
        )
      )[0];
      if (adoptable) {
        await exec(`UPDATE ucday_tareas_columnas SET legacy_id = :lid, orden = :orden, updated_at = now() WHERE id = :id`, { id: adoptable.id, lid, orden }, t);
        c.updated++;
      } else {
        await exec(
          `INSERT INTO ucday_tareas_columnas (edicion_id, nombre, orden, legacy_id, created_at, updated_at) VALUES (:ed, :nombre, :orden, :lid, now(), now())`,
          { ...ed, nombre, orden, lid },
          t,
        );
        c.created++;
      }
    }
    c.deleted = await borrarAusentes("ucday_tareas_columnas", presentes, "AND edicion_id = :ed", ed, t);
    out.columnas = c;
  }

  /* Tareas */
  if (Array.isArray(data.tareas)) {
    const c: Conteo = { created: 0, updated: 0, deleted: 0, total: data.tareas.length };
    const cols = await mapa("ucday_tareas_columnas", t);
    const staff = await mapa("ucday_staff", t);
    const existentes = await mapa("ucday_tareas", t);
    const presentes: number[] = [];
    for (const r of data.tareas) {
      const lid = legacyId(r);
      const titulo = txt(r.titulo, 200);
      const columnaId = cols.get(Number(r.columna_id));
      if (lid === null || !titulo || !columnaId) {
        out.warnings.push(`Tarea ${r?.id ?? "?"} sin título o con columna desconocida: no se importa.`);
        continue;
      }
      presentes.push(lid);
      let responsableId: number | null = null;
      if (r.responsable_id !== null && r.responsable_id !== undefined) {
        responsableId = staff.get(Number(r.responsable_id)) ?? null;
        if (responsableId === null) out.warnings.push(`Tarea ${lid}: responsable ${r.responsable_id} no está en el staff importado (queda sin asignar).`);
      }
      const prioridad = (PRIORIDADES as readonly string[]).includes(String(r.prioridad)) ? String(r.prioridad) : "Media";
      const f = String(r.fecha_estimada ?? "").slice(0, 10);
      const fila = {
        ed: edicionId,
        columnaId,
        responsableId,
        titulo,
        descripcion: txt(r.descripcion, 20000),
        prioridad,
        fechaEstimada: validYmd(f) ? f : null,
        orden: Number.isSafeInteger(Number(r.orden)) ? Number(r.orden) : 0,
        creado: fechaAr(r.creado_en) ?? new Date(),
        lid,
      };
      const id = existentes.get(lid);
      if (id) {
        await exec(
          `UPDATE ucday_tareas SET edicion_id = :ed, columna_id = :columnaId, responsable_id = :responsableId, titulo = :titulo,
              descripcion = :descripcion, prioridad = :prioridad, fecha_estimada = :fechaEstimada, orden = :orden,
              created_at = :creado, updated_at = now() WHERE id = :id`,
          { ...fila, id },
          t,
        );
        c.updated++;
      } else {
        await exec(
          `INSERT INTO ucday_tareas (edicion_id, columna_id, responsable_id, titulo, descripcion, prioridad, fecha_estimada, orden, legacy_id, created_at, updated_at)
           VALUES (:ed, :columnaId, :responsableId, :titulo, :descripcion, :prioridad, :fechaEstimada, :orden, :lid, :creado, now())`,
          fila,
          t,
        );
        c.created++;
      }
    }
    c.deleted = await borrarAusentes("ucday_tareas", presentes, "AND edicion_id = :ed", ed, t);
    out.tareas = c;
  }

  /* Comentarios */
  if (Array.isArray(data.tarea_comentarios)) {
    const c: Conteo = { created: 0, updated: 0, deleted: 0, total: data.tarea_comentarios.length };
    const tareas = await mapa("ucday_tareas", t);
    const existentes = await mapa("ucday_tarea_comentarios", t);
    const presentes: number[] = [];
    for (const r of data.tarea_comentarios) {
      const lid = legacyId(r);
      const tareaId = tareas.get(Number(r.tarea_id));
      const texto = txt(r.texto, 20000);
      if (lid === null || !tareaId || !texto) {
        out.warnings.push(`Comentario ${r?.id ?? "?"} sin tarea o sin texto: no se importa.`);
        continue;
      }
      presentes.push(lid);
      const fila = { tareaId, autor: txt(r.autor, 120) ?? "Usuario", texto, creado: fechaAr(r.creado_en) ?? new Date(), lid };
      const id = existentes.get(lid);
      if (id) {
        await exec(
          `UPDATE ucday_tarea_comentarios SET tarea_id = :tareaId, autor = :autor, texto = :texto, created_at = :creado, updated_at = now() WHERE id = :id`,
          { ...fila, id },
          t,
        );
        c.updated++;
      } else {
        await exec(
          `INSERT INTO ucday_tarea_comentarios (tarea_id, autor, texto, legacy_id, created_at, updated_at) VALUES (:tareaId, :autor, :texto, :lid, :creado, now())`,
          fila,
          t,
        );
        c.created++;
      }
    }
    c.deleted = await borrarAusentes(
      "ucday_tarea_comentarios",
      presentes,
      "AND tarea_id IN (SELECT id FROM ucday_tareas WHERE edicion_id = :ed)",
      ed,
      t,
    );
    out.comentarios = c;
  }

  /* Imágenes */
  if (Array.isArray(data.tarea_imagenes)) {
    const c = { created: 0, updated: 0, deleted: 0, total: data.tarea_imagenes.length, copiadas: 0, faltantes: 0 };
    const tareas = await mapa("ucday_tareas", t);
    const existentes = await mapa("ucday_tarea_imagenes", t);
    const presentes: number[] = [];
    const destino = path.join(opts.filesDir, "tareas");
    for (const r of data.tarea_imagenes) {
      const lid = legacyId(r);
      const tareaId = tareas.get(Number(r.tarea_id));
      if (lid === null || !tareaId) {
        out.warnings.push(`Imagen ${r?.id ?? "?"} sin tarea: no se importa.`);
        continue;
      }
      if (!opts.tareasDir) {
        c.faltantes++;
        continue;
      }
      // Solo el nombre del archivo (nada de rutas del export).
      const base = path.basename(String(r.archivo ?? ""));
      const origen = path.join(opts.tareasDir, base);
      let buf: Buffer | null = null;
      try {
        const st = fs.lstatSync(origen);
        if (st.isFile() && st.size <= IMAGEN_MAX_BYTES) buf = fs.readFileSync(origen);
      } catch {
        buf = null;
      }
      const tipo = buf ? tipoDeImagen(buf) : null;
      if (!buf || !tipo) {
        c.faltantes++;
        out.warnings.push(`Imagen ${lid} (${base}): no está en la copia o no es una imagen válida.`);
        continue;
      }
      presentes.push(lid);
      // Nombre estable por fila y contenido (re-ejecutable, y dos filas nunca comparten archivo:
      // borrar una imagen desde el panel no rompe otra).
      const archivo = `tarea_${crypto.createHash("sha256").update(`${lid}:`).update(buf).digest("hex").slice(0, 20)}.${tipo}`;
      if (!nombreEnDiscoValido(archivo)) continue;
      const full = path.join(destino, archivo);
      if (opts.apply && !fs.existsSync(full)) {
        fs.mkdirSync(destino, { recursive: true, mode: 0o750 });
        fs.writeFileSync(full, buf, { mode: 0o640 });
        c.copiadas++;
      }
      const id = existentes.get(lid);
      const fila = { tareaId, archivo, lid, creado: fechaAr(r.creado_en) ?? new Date() };
      if (id) {
        await exec(`UPDATE ucday_tarea_imagenes SET tarea_id = :tareaId, archivo = :archivo, updated_at = now() WHERE id = :id`, { ...fila, id }, t);
        c.updated++;
      } else {
        await insertId(
          `INSERT INTO ucday_tarea_imagenes (tarea_id, archivo, legacy_id, created_at, updated_at) VALUES (:tareaId, :archivo, :lid, :creado, now())`,
          fila,
          t,
        );
        c.created++;
      }
    }
    // Sin copia de uploads no se borran las imágenes ya importadas.
    if (opts.tareasDir) {
      c.deleted = await borrarAusentes(
        "ucday_tarea_imagenes",
        presentes,
        "AND tarea_id IN (SELECT id FROM ucday_tareas WHERE edicion_id = :ed)",
        ed,
        t,
      );
    }
    out.imagenes = c;
  }

  /* Base de conocimiento: documentos */
  if (Array.isArray(data.kb_archivos)) {
    const c: Conteo = { created: 0, updated: 0, deleted: 0, total: data.kb_archivos.length };
    const existentes = await mapa("ucday_kb_archivos", t);
    const presentes: number[] = [];
    for (const r of data.kb_archivos) {
      const lid = legacyId(r);
      const nombre = txt(r.nombre, 255);
      if (lid === null || !nombre) continue;
      presentes.push(lid);
      const texto = txt(r.texto, KB_TEXTO_MAX) ?? "";
      const fila = { ed: edicionId, nombre, texto, chars: kbLen(texto), lid, creado: fechaAr(r.creado_en) ?? new Date() };
      const id = existentes.get(lid);
      if (id) {
        await exec(
          `UPDATE ucday_kb_archivos SET edicion_id = :ed, nombre = :nombre, texto = :texto, chars = :chars, created_at = :creado, updated_at = now() WHERE id = :id`,
          { ...fila, id },
          t,
        );
        c.updated++;
      } else {
        await exec(
          `INSERT INTO ucday_kb_archivos (edicion_id, nombre, texto, chars, legacy_id, created_at, updated_at) VALUES (:ed, :nombre, :texto, :chars, :lid, :creado, now())`,
          fila,
          t,
        );
        c.created++;
      }
    }
    c.deleted = await borrarAusentes("ucday_kb_archivos", presentes, "AND edicion_id = :ed", ed, t);
    out.kbArchivos = c;
  }

  /* Base de conocimiento: texto libre */
  if (Array.isArray(data.configuracion)) {
    const fila = data.configuracion.find((r) => r && r.clave === "kb_texto");
    if (fila) {
      const texto = String(fila.valor ?? "").replace(/\u0000/g, "").trim();
      const n = await exec(`UPDATE ucday_kb_textos SET texto = :texto, updated_at = now() WHERE edicion_id = :ed`, { ...ed, texto }, t);
      if (n === 0) {
        await exec(`INSERT INTO ucday_kb_textos (edicion_id, texto, created_at, updated_at) VALUES (:ed, :texto, now(), now())`, { ...ed, texto }, t);
      }
      out.kbTexto = { chars: kbLen(texto) };
    } else out.kbTexto = null;
  }

  return out;
};

/** Para el hook de E1 al crear una edición copiando catálogos: copia las columnas del tablero. */
export const copiarColumnas = async (desde: number, hacia: number, t: Transaction) => {
  await exec(
    `INSERT INTO ucday_tareas_columnas (edicion_id, nombre, orden, created_at, updated_at)
     SELECT :hacia, nombre, orden, now(), now() FROM ucday_tareas_columnas WHERE edicion_id = :desde ORDER BY orden, id`,
    { desde, hacia },
    t,
  );
};
