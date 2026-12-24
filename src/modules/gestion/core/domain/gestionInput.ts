import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Validación de staff y áreas: mismas reglas que staff.php / areas.php del sistema en PHP.
 * Solo se leen los campos conocidos (nada de id, legacyId ni fechas desde el body).
 */
export type StaffInput = {
  nombreApellido: string;
  telefono: string;
  email: string | null;
  fechaNacimiento: string | null;
  estado: "activo" | "inactivo";
  areaIds: number[];
};

export type AreaInput = {
  nombre: string;
  encargadoId: number | null;
};

export type StaffFilters = { q: string | null; areaId: number | null; estado: "activo" | "inactivo" | null };
export type AreaFilters = { q: string | null; encargadoId: number | null };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_INT = 2147483647;

export class GestionInputError extends CodedError {
  constructor(public readonly errors: string[]) {
    super(ERROR_CODES.GES_INVALID_INPUT, errors.join(" "), 400, "GestionInputError");
  }
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/** Entero positivo (id) o null si no lo es. */
export const toId = (v: unknown): number | null => {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  const n = Number(s);
  return n <= MAX_INT ? n : null;
};

/** Ids positivos, sin repetir (como $limpiarIds de staff.php). Lo que no es id se descarta. */
export const cleanIds = (v: unknown): number[] => {
  const list = Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v];
  const out: number[] = [];
  for (const item of list) {
    const id = toId(item);
    if (id !== null && !out.includes(id)) out.push(id);
  }
  return out;
};

const todayYmd = (now: Date): string => {
  // Fecha de hoy en Argentina (el sistema viejo comparaba con date('Y-m-d') del servidor AR).
  const ar = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return ar.toISOString().slice(0, 10);
};

const validYmd = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const parseEstado = (v: unknown): "activo" | "inactivo" => {
  if (v === undefined || v === null || v === "") return "activo";
  if (v === true || v === "activo") return "activo";
  if (v === false || v === "inactivo") return "inactivo";
  throw new GestionInputError(["El estado debe ser activo o inactivo."]);
};

export const parseStaffInput = (body: any, now: Date = new Date()): StaffInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const nombreApellido = text(b.nombreApellido);
  const telefono = text(b.telefono);
  const email = text(b.email);
  const fechaNacimiento = text(b.fechaNacimiento);

  if (!nombreApellido) errors.push("El nombre y apellido es obligatorio.");
  else if (nombreApellido.length > 150) errors.push("El nombre y apellido puede tener hasta 150 caracteres.");
  if (!telefono) errors.push("El teléfono es obligatorio.");
  else if (telefono.length > 50) errors.push("El teléfono puede tener hasta 50 caracteres.");
  if (email && (email.length > 150 || !EMAIL_RE.test(email))) errors.push("El email no tiene un formato válido.");
  if (fechaNacimiento) {
    if (!validYmd(fechaNacimiento)) errors.push("La fecha de nacimiento no es válida.");
    else if (fechaNacimiento > todayYmd(now)) errors.push("La fecha de nacimiento no puede ser futura.");
  }
  let estado: "activo" | "inactivo" = "activo";
  try {
    estado = parseEstado(b.estado);
  } catch (e) {
    errors.push(...(e as GestionInputError).errors);
  }
  if (b.areaIds !== undefined && b.areaIds !== null && !Array.isArray(b.areaIds)) {
    errors.push("Las áreas no son válidas.");
  }
  if (errors.length) throw new GestionInputError(errors);
  return {
    nombreApellido,
    telefono,
    email: email || null,
    fechaNacimiento: fechaNacimiento || null,
    estado,
    areaIds: cleanIds(b.areaIds),
  };
};

export const parseAreaInput = (body: any): AreaInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const nombre = text(b.nombre);
  if (!nombre) errors.push("El nombre del área es obligatorio.");
  else if (nombre.length > 100) errors.push("El nombre del área puede tener hasta 100 caracteres.");
  let encargadoId: number | null = null;
  if (b.encargadoId !== undefined && b.encargadoId !== null && b.encargadoId !== "") {
    encargadoId = toId(b.encargadoId);
    if (encargadoId === null) errors.push("El encargado no es válido.");
  }
  if (errors.length) throw new GestionInputError(errors);
  return { nombre, encargadoId };
};

const searchText = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s.slice(0, 100) : null;
};

/** Filtros del listado (como los GET de staff.php): lo inválido se ignora. */
export const parseStaffFilters = (query: any): StaffFilters => {
  const q = query ?? {};
  const estado = q.estado === "activo" || q.estado === "inactivo" ? q.estado : null;
  return { q: searchText(q.q), areaId: toId(q.areaId), estado };
};

export const parseAreaFilters = (query: any): AreaFilters => {
  const q = query ?? {};
  return { q: searchText(q.q), encargadoId: toId(q.encargadoId) };
};

/** Patrón para ILIKE con el texto literal (escapa \, % y _). */
export const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
