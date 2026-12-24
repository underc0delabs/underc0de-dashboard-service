import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Tareas de Underc0de Day (kanban): mismas reglas que tareas_api.php del backoffice en PHP.
 * Solo se leen los campos conocidos del body (nada de id, edicionId, orden ni legacyId).
 */
export const PRIORIDADES = ["Alta", "Media", "Baja"] as const;
export type Prioridad = (typeof PRIORIDADES)[number];

export type TareaInput = {
  titulo: string;
  descripcion: string | null;
  columnaId: number;
  /** Id de ucday_staff de la misma edición, o null (sin asignar). */
  responsableId: number | null;
  prioridad: Prioridad;
  fechaEstimada: string | null;
};

export const TITULO_MAX = 200;
export const DESCRIPCION_MAX = 20000;
export const COLUMNA_MAX = 80;
export const COMENTARIO_MAX = 2000;
/** Columnas que se crean solas en una edición sin tablero (como schema.php). */
export const COLUMNAS_INICIALES = ["Por Hacer", "En progreso", "Bloqueado", "Listo"] as const;

const MAX_INT = 2147483647;

export class TareasInputError extends CodedError {
  constructor(message: string, code: string = ERROR_CODES.UDY_TAR_INVALID, status = 400) {
    super(code, message, status, "TareasInputError");
  }
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const len = (s: string): number => Array.from(s).length;

/** Entero positivo (id) o null si no lo es. */
export const toId = (v: unknown): number | null => {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  const n = Number(s);
  return n <= MAX_INT ? n : null;
};

export const validYmd = (s: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

/**
 * tarea_input() de PHP. Las referencias (columna de la edición, staff de la edición) las controla
 * el servicio contra la base; acá solo el formato.
 * Como PHP, un responsable que no es del staff de la edición queda sin asignar (lo resuelve el servicio).
 */
export const parseTarea = (body: unknown): TareaInput => {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const titulo = text(b.titulo);
  if (titulo === "") throw new TareasInputError("El título es obligatorio.");
  if (len(titulo) > TITULO_MAX) throw new TareasInputError(`El título es demasiado largo (máx. ${TITULO_MAX} caracteres).`);
  const descripcion = text(b.descripcion);
  if (len(descripcion) > DESCRIPCION_MAX) {
    throw new TareasInputError(`La descripción es demasiado larga (máx. ${DESCRIPCION_MAX} caracteres).`);
  }
  const columnaId = toId(b.columnaId);
  if (columnaId === null) throw new TareasInputError("La columna elegida no existe.", ERROR_CODES.UDY_TAR_REFERENCE);
  const rawResp = b.responsableId;
  let responsableId: number | null = null;
  if (rawResp !== undefined && rawResp !== null && text(rawResp) !== "") {
    responsableId = toId(rawResp);
    if (responsableId === null) throw new TareasInputError("El responsable elegido no existe.", ERROR_CODES.UDY_TAR_REFERENCE);
  }
  const p = text(b.prioridad);
  // Como PHP: una prioridad desconocida queda en Media.
  const prioridad: Prioridad = (PRIORIDADES as readonly string[]).includes(p) ? (p as Prioridad) : "Media";
  const fecha = text(b.fechaEstimada);
  if (fecha !== "" && !validYmd(fecha)) throw new TareasInputError("La fecha estimada no es válida.");
  return {
    titulo,
    descripcion: descripcion === "" ? null : descripcion,
    columnaId,
    responsableId,
    prioridad,
    fechaEstimada: fecha === "" ? null : fecha,
  };
};

/** col_crear / col_renombrar. */
export const parseNombreColumna = (body: unknown): string => {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const nombre = text(b.nombre);
  if (nombre === "" || len(nombre) > COLUMNA_MAX) {
    throw new TareasInputError(`Poné un nombre de columna (máx. ${COLUMNA_MAX} caracteres).`);
  }
  return nombre;
};

/** comentar. */
export const parseComentario = (body: unknown): string => {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const texto = text(b.texto);
  if (texto === "") throw new TareasInputError("Escribí un comentario.");
  if (len(texto) > COMENTARIO_MAX) {
    throw new TareasInputError(`El comentario es demasiado largo (máx. ${COMENTARIO_MAX} caracteres).`);
  }
  return texto;
};

/**
 * mover_tarea: columna destino y orden de esa columna (ids separados por coma o lista).
 * Se descartan los que no son ids y los repetidos; hasta 1000.
 */
export const parseMover = (body: unknown): { columnaId: number; ordenIds: number[] } => {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const columnaId = toId(b.columnaId);
  if (columnaId === null) throw new TareasInputError("La columna destino no existe.", ERROR_CODES.UDY_TAR_REFERENCE);
  const raw = Array.isArray(b.ordenIds) ? b.ordenIds : typeof b.ordenIds === "string" ? b.ordenIds.split(",") : [];
  const ordenIds: number[] = [];
  for (const x of raw.slice(0, 1000)) {
    const id = toId(x);
    if (id !== null && !ordenIds.includes(id)) ordenIds.push(id);
  }
  return { columnaId, ordenIds };
};

/** col_mover: "izq" o "der" (cualquier otra cosa es "der", como PHP). */
export const parseDireccion = (body: unknown): "izq" | "der" => {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  return b.dir === "izq" ? "izq" : "der";
};
