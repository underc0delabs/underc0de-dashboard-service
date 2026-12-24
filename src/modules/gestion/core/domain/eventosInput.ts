import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { cleanIds } from "./gestionInput.js";
import { ModuloInputError, toBool, validYmd } from "./e3Input.js";

/**
 * Eventos fusionados (app + gestión). Reglas de eventos.php del sistema viejo, con el
 * vocabulario de la app:
 * - tipo obligatorio; "charla" de gestión es "talk" de la app (mismo evento, mismo rótulo).
 * - staff para cualquier tipo; merchandising solo en Stand; speakers solo en Charla (talk).
 * - fecha de inicio obligatoria; fin opcional y no anterior; en el mismo día la hora de fin
 *   no puede ser anterior a la de inicio.
 * Solo se leen los campos conocidos (nada de id, origen, legacyId, imageUrl ni visibleInApp:
 * la publicación la decide el servicio según el rol).
 */

/** Tipos (valor guardado → rótulo del panel). Los tres primeros son los de gestión. */
export const EVENT_TIPOS = ["stand", "talk", "hackathon", "meetup", "workshop", "party", "online", "other"] as const;
export type EventTipo = (typeof EVENT_TIPOS)[number];
export const TIPOS_GESTION: readonly EventTipo[] = ["stand", "talk", "hackathon"];

export const EVENT_MODALIDADES = ["presencial", "virtual", "hibrida"] as const;
export type EventModalidad = (typeof EVENT_MODALIDADES)[number];

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

const HORA_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** "9:05", "09:05", "09:05:00" → "09:05"; vacío → ""; inválido → null. */
export const parseHora = (v: unknown): string | null => {
  const s = text(v);
  if (!s) return "";
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (!m) return null;
  const h = `${m[1].padStart(2, "0")}:${m[2]}`;
  return HORA_RE.test(h) ? h : null;
};

/** Campos públicos: los que ve la app cuando el evento se publica. */
export type EventoPublico = {
  title: string;
  eventType: EventTipo;
  description: string | null;
  startDate: string;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  place: string | null;
  modality: EventModalidad;
};

/** Campos internos de gestión: nunca salen por la app. */
export type EventoInterno = {
  internalNotes: string | null;
  staffIds: number[];
  merchandisingIds: number[];
  speakerIds: number[];
};

/** Lo que solo Admin manda (publicación y texto para la app). */
export type EventoAdmin = {
  notes?: string | null;
  visibleInApp?: boolean;
  removeImage?: boolean;
};

const maxLen = (errors: string[], value: string, max: number, label: string) => {
  if (value.length > max) errors.push(`${label} no puede superar los ${max} caracteres.`);
};

/** Ids de un multipart: "1,2,3" o ["1","2"] o [1,2]. */
const idList = (v: unknown): number[] => cleanIds(typeof v === "string" && v.includes(",") ? v.split(",") : v);

export const parseEventoPublico = (body: any): EventoPublico => {
  const b = body ?? {};
  const errors: string[] = [];
  const title = text(b.title);
  const eventType = text(b.eventType);
  const description = text(b.description);
  const startDate = text(b.startDate).slice(0, 10);
  const endDate = text(b.endDate).slice(0, 10);
  const startTime = parseHora(b.startTime);
  const endTime = parseHora(b.endTime);
  const place = text(b.place);
  const modalityRaw = text(b.modality);

  if (!title) errors.push("El título del evento es obligatorio.");
  else maxLen(errors, title, 200, "El título");
  if (!(EVENT_TIPOS as readonly string[]).includes(eventType)) errors.push("Elegí el tipo de evento.");
  if (!startDate) errors.push("La fecha de inicio es obligatoria (el evento se muestra en el calendario).");
  else if (!validYmd(startDate)) errors.push("La fecha de inicio no es válida.");
  if (endDate && !validYmd(endDate)) errors.push("La fecha de fin no es válida.");
  else if (endDate && startDate && validYmd(startDate) && endDate < startDate) {
    errors.push("La fecha de fin no puede ser anterior a la de inicio.");
  }
  if (startTime === null) errors.push("La hora de inicio no es válida.");
  if (endTime === null) errors.push("La hora de fin no es válida.");
  const mismoDia = !endDate || endDate === startDate;
  if (mismoDia && startTime && endTime && endTime < startTime) {
    errors.push("La hora de fin no puede ser anterior a la de inicio.");
  }
  maxLen(errors, place, 200, "El lugar");
  if (modalityRaw && !(EVENT_MODALIDADES as readonly string[]).includes(modalityRaw)) {
    errors.push("La modalidad debe ser presencial, virtual o híbrida.");
  }
  maxLen(errors, description, 65000, "La descripción");
  if (errors.length) throw new ModuloInputError(ERROR_CODES.GEV_INVALID_INPUT, errors);
  return {
    title,
    eventType: eventType as EventTipo,
    description: description || null,
    startDate,
    endDate: endDate || null,
    startTime: startTime || null,
    endTime: endTime || null,
    place: place || null,
    modality: (modalityRaw || "presencial") as EventModalidad,
  };
};

/** Asignaciones según el tipo (como eventos.php): merch solo Stand, speakers solo Charla. */
export const parseEventoInterno = (body: any, eventType: string | null | undefined): EventoInterno => {
  const b = body ?? {};
  const errors: string[] = [];
  const internalNotes = text(b.internalNotes);
  maxLen(errors, internalNotes, 65000, "Las notas internas");
  if (errors.length) throw new ModuloInputError(ERROR_CODES.GEV_INVALID_INPUT, errors);
  return {
    internalNotes: internalNotes || null,
    staffIds: idList(b.staffIds),
    merchandisingIds: eventType === "stand" ? idList(b.merchandisingIds) : [],
    speakerIds: eventType === "talk" ? idList(b.speakerIds) : [],
  };
};

/** Solo Admin: "Visible en la app", notas para la app y quitar la foto. Lo que no viene, no cambia. */
export const parseEventoAdmin = (body: any): EventoAdmin => {
  const b = body ?? {};
  const out: EventoAdmin = {};
  if (b.notes !== undefined) {
    const notes = text(b.notes);
    if (notes.length > 65000) {
      throw new ModuloInputError(ERROR_CODES.GEV_INVALID_INPUT, ["Las notas para la app no pueden superar los 65000 caracteres."]);
    }
    out.notes = notes || null;
  }
  if (b.visibleInApp !== undefined && b.visibleInApp !== "") out.visibleInApp = toBool(b.visibleInApp);
  if (b.removeImage !== undefined) out.removeImage = toBool(b.removeImage);
  return out;
};

export type EventoFilters = {
  q: string | null;
  eventType: EventTipo | null;
  modality: EventModalidad | null;
  /** "1" publicados en la app, "0" no publicados. */
  visibleInApp: boolean | null;
  when: "upcoming" | "past" | null;
};

export const parseEventoFilters = (query: any): EventoFilters => {
  const q = query ?? {};
  const search = text(q.q).slice(0, 100);
  return {
    q: search || null,
    eventType: (EVENT_TIPOS as readonly string[]).includes(q.eventType) ? q.eventType : null,
    modality: (EVENT_MODALIDADES as readonly string[]).includes(q.modality) ? q.modality : null,
    visibleInApp: q.visibleInApp === "1" || q.visibleInApp === "true" ? true : q.visibleInApp === "0" || q.visibleInApp === "false" ? false : null,
    when: q.when === "upcoming" || q.when === "past" ? q.when : null,
  };
};

/** ?mes=YYYY-MM del calendario (como ?m= de calendario.php): inválido → el mes actual. */
export const parseMes = (v: unknown, hoy: string): { mes: string; desde: string; hasta: string } => {
  const s = text(v);
  const mes = /^\d{4}-(0[1-9]|1[0-2])$/.test(s) && Number(s.slice(0, 4)) >= 1900 && Number(s.slice(0, 4)) <= 2200 ? s : hoy.slice(0, 7);
  const [y, m] = mes.split("-").map(Number);
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { mes, desde: `${mes}-01`, hasta: `${mes}-${String(ultimo).padStart(2, "0")}` };
};

/**
 * Cumpleaños de un miembro en un año: el 29/2 en año no bisiesto se festeja el 28; si en ese año
 * todavía no había nacido, null. Devuelve fecha y edad.
 */
export const cumpleEn = (fechaNacimiento: string, anio: number): { fecha: string; anios: number } | null => {
  if (!validYmd(fechaNacimiento)) return null;
  const [aN, mN, dN] = fechaNacimiento.split("-").map(Number);
  if (anio <= aN) return null;
  const bisiesto = (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;
  const d = mN === 2 && dN === 29 && !bisiesto ? 28 : dN;
  return { fecha: `${anio}-${String(mN).padStart(2, "0")}-${String(d).padStart(2, "0")}`, anios: anio - aN };
};
