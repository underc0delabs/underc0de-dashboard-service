import crypto from "crypto";
import { QueryTypes, type Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { legacyIdOf } from "../core/legacyImportE3.js";
import { legacyPairs, mapEvento, type LegacyE4 } from "../core/legacyImportE4.js";

/**
 * Aplica la importación de eventos (ver core/legacyImportE4.ts) dentro de la transacción de
 * runLegacyImport. Solo si el export trae la lista "eventos".
 *
 * - Eventos importados (legacyId): se crean como eventos de gestión SIN publicar en la app
 *   (visibleInApp = false, origen = 'gestion'); si ya están, se actualizan los datos que vienen
 *   de gestión (título, tipo, fechas, horas, lugar, modalidad, descripción y notas internas).
 *   Nunca se tocan "Visible en la app", la foto ni las notas para la app: eso se decide en el panel.
 *   Uno borrado en el panel que gestión todavía tiene se restaura (como en el resto de la importación).
 * - Los que gestión ya no tiene se borran (baja lógica), salvo que estén publicados en la app:
 *   esos se dejan y se avisa.
 * - Asignaciones (staff, merchandising, speakers) de los eventos importados: se reescriben con las
 *   de gestión. Las de eventos creados desde el panel no se tocan.
 */
export type E4ImportSummary = {
  eventos?: { created: number; updated: number; unchanged: number; restored: number; deleted: number; total: number };
  vinculos?: { staff: number; merchandising: number; speakers: number };
  warnings: string[];
};

const q = async (sql: string, replacements: Record<string, unknown>, t: Transaction) =>
  sequelize.query(sql, { replacements, transaction: t, type: QueryTypes.SELECT }) as Promise<any[]>;

const exec = async (sql: string, replacements: Record<string, unknown>, t: Transaction): Promise<number> => {
  const [, meta] = (await sequelize.query(sql, { replacements, transaction: t })) as unknown as [unknown, unknown];
  return Number(typeof meta === "number" ? meta : (meta as { rowCount?: number })?.rowCount) || 0;
};

const legacyMap = async (tabla: string, t: Transaction) => {
  const m = new Map<number, number>();
  for (const r of await q(`SELECT id, "legacyId" FROM "${tabla}" WHERE "legacyId" IS NOT NULL`, {}, t)) {
    m.set(Number(r.legacyId), Number(r.id));
  }
  return m;
};

const COLS = ["title", "eventType", "description", "startDate", "endDate", "startTime", "endTime", "place", "modality", "internalNotes"] as const;

const LINKS = [
  { key: "evento_staff", otro: "staff_id", tabla: "GestionEventoStaff", col: "staffId", origen: "GestionStaff", label: "staff" },
  {
    key: "evento_merchandising",
    otro: "merchandising_id",
    tabla: "GestionEventoMerchandising",
    col: "merchandisingId",
    origen: "GestionMerchandising",
    label: "merchandising",
  },
  { key: "evento_speakers", otro: "speaker_id", tabla: "GestionEventoSpeakers", col: "speakerId", origen: "GestionSpeakers", label: "speakers" },
] as const;

export const hasE4Data = (data: LegacyE4) => Array.isArray(data.eventos);

export const importE4 = async (data: LegacyE4, t: Transaction): Promise<E4ImportSummary> => {
  const s: E4ImportSummary = { warnings: [] };
  if (!hasE4Data(data)) return s;
  const sum = (s.eventos = { created: 0, updated: 0, unchanged: 0, restored: 0, deleted: 0, total: 0 });
  const now = new Date();

  // Eventos ya importados (también los borrados en el panel).
  const actuales = new Map<number, any>();
  for (const r of await q(
    `SELECT id, "legacyId", "deletedAt", title, "eventType", description, to_char("startDate", 'YYYY-MM-DD') AS "startDate",
            to_char("endDate", 'YYYY-MM-DD') AS "endDate", "startTime", "endTime", place, modality, "internalNotes"
     FROM "Events" WHERE "legacyId" IS NOT NULL`,
    {},
    t,
  )) {
    actuales.set(Number(r.legacyId), r);
  }

  const eventoMap = new Map<number, string>();
  const legacyIds: number[] = [];
  for (const e of data.eventos ?? []) {
    const legacyId = legacyIdOf(e.id);
    const row = mapEvento(e);
    if (legacyId === null || !row.startDate || !row.title) {
      s.warnings.push(`evento #${e?.id}: id, título o fecha de inicio inválidos; omitido`);
      continue;
    }
    legacyIds.push(legacyId);
    const actual = actuales.get(legacyId);
    if (!actual) {
      const id = crypto.randomUUID();
      await exec(
        `INSERT INTO "Events" (id, ${COLS.map((c) => `"${c}"`).join(", ")}, "visibleInApp", origen, "legacyId", "createdAt", "updatedAt")
         VALUES (:id, ${COLS.map((c) => `:${c}`).join(", ")}, false, 'gestion', :legacyId, :now, :now)`,
        { ...row, id, legacyId, now },
        t,
      );
      sum.created++;
      eventoMap.set(legacyId, id);
      continue;
    }
    const id = String(actual.id);
    eventoMap.set(legacyId, id);
    const norm = (v: unknown) => (v === undefined || v === null ? null : String(v));
    const changed = COLS.some((c) => norm(actual[c]) !== norm(row[c]));
    const deleted = actual.deletedAt !== null && actual.deletedAt !== undefined;
    if (!changed && !deleted) {
      sum.unchanged++;
      continue;
    }
    await exec(
      `UPDATE "Events" SET ${COLS.map((c) => `"${c}" = :${c}`).join(", ")}, "deletedAt" = NULL, "updatedAt" = :now WHERE id = :id`,
      { ...row, id, now },
      t,
    );
    if (deleted) sum.restored++;
    else sum.updated++;
  }

  // Los que gestión ya no tiene: baja lógica, salvo los publicados en la app.
  const sobran = [...actuales.entries()].filter(([lid, r]) => !legacyIds.includes(lid) && !r.deletedAt);
  for (const [lid, r] of sobran) {
    const pub = await q(`SELECT "visibleInApp" FROM "Events" WHERE id = :id`, { id: r.id }, t);
    if (pub[0]?.visibleInApp === true) {
      s.warnings.push(`evento #${lid} ya no está en gestión pero está publicado en la app: no se borra`);
      continue;
    }
    sum.deleted += await exec(`UPDATE "Events" SET "deletedAt" = :now, "updatedAt" = :now WHERE id = :id`, { id: r.id, now }, t);
  }

  // Asignaciones de los eventos importados.
  s.vinculos = { staff: 0, merchandising: 0, speakers: 0 };
  const importados = [...eventoMap.values()];
  for (const l of LINKS) {
    const rows = (data as any)[l.key];
    if (!Array.isArray(rows)) continue;
    const otros = await legacyMap(l.origen, t);
    if (importados.length) await exec(`DELETE FROM "${l.tabla}" WHERE "eventId" IN (:ids)`, { ids: importados }, t);
    for (const [ev, otro] of legacyPairs(rows, l.otro as any)) {
      const eventId = eventoMap.get(ev);
      const otroId = otros.get(otro);
      if (!eventId || otroId === undefined) {
        s.warnings.push(`${l.label}: vínculo evento #${ev} ↔ #${otro} sin evento o registro importado; omitido`);
        continue;
      }
      await exec(
        `INSERT INTO "${l.tabla}" ("eventId", "${l.col}", "createdAt") VALUES (:eventId, :otroId, :now)`,
        { eventId, otroId, now },
        t,
      );
      s.vinculos[l.label]++;
    }
  }

  sum.total = Number((await q(`SELECT COUNT(*) AS n FROM "Events" WHERE "legacyId" IS NOT NULL AND "deletedAt" IS NULL`, {}, t))[0].n);
  return s;
};
