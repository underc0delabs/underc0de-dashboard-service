/**
 * Importación de los eventos del sistema de gestión en PHP (eventos, evento_staff,
 * evento_merchandising, evento_speakers) a los eventos de la app (tabla Events) y sus
 * asignaciones. Re-ejecutable: cada evento guarda su id viejo (legacyId).
 *
 * Parte pura: conversión de filas. infrastructure/legacyImporterE4.ts la aplica.
 */
import { parseHora } from "./domain/eventosInput.js";
import { cleanDate, cleanText } from "./legacyImport.js";
import { legacyIdOf } from "./legacyImportE3.js";

type Id = number | string;

export type LegacyEvento = {
  id: Id;
  titulo: string;
  descripcion: string | null;
  fecha_inicio: string;
  fecha_fin: string | null;
  hora_inicio: string | null;
  hora_fin: string | null;
  lugar: string | null;
  modalidad: string;
  tipo: string;
  notas: string | null;
};
export type LegacyEventoStaff = { evento_id: Id; staff_id: Id };
export type LegacyEventoMerch = { evento_id: Id; merchandising_id: Id };
export type LegacyEventoSpeaker = { evento_id: Id; speaker_id: Id };

export type LegacyE4 = {
  eventos?: LegacyEvento[];
  evento_staff?: LegacyEventoStaff[];
  evento_merchandising?: LegacyEventoMerch[];
  evento_speakers?: LegacyEventoSpeaker[];
};

/** Tipos de gestión → tipos de la app ("charla" es "talk": en la app ya se llamaba Charla). */
export const TIPO_LEGACY: Record<string, string> = { stand: "stand", charla: "talk", hackathon: "hackathon" };

const hora = (v: unknown): string | null => {
  const h = parseHora(v);
  return h ? h : null;
};

/** Fila de eventos (MySQL) → columnas de Events. Nunca toca visibleInApp, notes ni imageUrl (son de la app). */
export const mapEvento = (e: LegacyEvento) => ({
  title: String(cleanText(e.titulo) ?? "").slice(0, 200),
  eventType: TIPO_LEGACY[String(e.tipo ?? "")] ?? "other",
  description: cleanText(e.descripcion),
  startDate: cleanDate(e.fecha_inicio),
  endDate: cleanDate(e.fecha_fin),
  startTime: hora(e.hora_inicio),
  endTime: hora(e.hora_fin),
  place: cleanText(e.lugar)?.slice(0, 200) ?? null,
  modality: e.modalidad === "virtual" ? "virtual" : "presencial",
  internalNotes: cleanText(e.notas),
});

/** Vínculos válidos [eventoLegacy, otroLegacy], sin repetir. */
export const legacyPairs = <T extends Record<string, unknown>>(rows: T[] | undefined, otro: keyof T): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  const seen = new Set<string>();
  for (const r of rows ?? []) {
    const a = legacyIdOf(r.evento_id);
    const b = legacyIdOf(r[otro]);
    if (a === null || b === null || seen.has(`${a}:${b}`)) continue;
    seen.add(`${a}:${b}`);
    out.push([a, b]);
  }
  return out;
};
