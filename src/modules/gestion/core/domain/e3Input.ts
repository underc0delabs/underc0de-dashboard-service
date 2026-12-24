import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { toId } from "./gestionInput.js";

/**
 * Validación de empresas, pasantes, pasantías y publicaciones: mismas reglas que
 * empresas.php, pasantes.php, pasantias.php y publicaciones.php del sistema en PHP.
 * Solo se leen los campos conocidos (nada de id, legacyId, rutas de archivos ni fechas de alta).
 * El body puede venir como JSON o como multipart (todo string).
 */

export class ModuloInputError extends CodedError {
  constructor(code: string, public readonly errors: string[]) {
    super(code, errors.join(" "), 400, "GestionInputError");
  }
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/** Switch SÍ/NO: true, "true", "1", 1, "on", "si" → true; lo demás false (isset() de PHP con checkbox). */
export const toBool = (v: unknown): boolean =>
  v === true || v === 1 || (typeof v === "string" && ["1", "true", "on", "si", "sí"].includes(v.trim().toLowerCase()));

/** Id opcional: vacío → null; inválido → error. */
const optionalId = (v: unknown, errors: string[], msg: string): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const id = toId(v);
  if (id === null) errors.push(msg);
  return id;
};

export const validYmd = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** Hoy en Argentina (UTC-3, sin horario de verano), como date('Y-m-d') del servidor viejo. */
export const hoyAr = (now: Date): string => new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Como FILTER_VALIDATE_URL para http(s): esquema, host ASCII válido, sin espacios.
 * (Solo aceptamos http/https: el valor termina en un href del panel.)
 */
export const urlValida = (u: string): boolean => {
  if (u.length > 255 || /[\s<>"'`\\]/.test(u) || /[^\x21-\x7e]/.test(u)) return false;
  const m = /^https?:\/\/([^/?#]+)(?:[/?#].*)?$/i.exec(u);
  if (!m) return false;
  let host = m[1];
  if (host.includes("@")) host = host.slice(host.lastIndexOf("@") + 1);
  host = host.replace(/:\d{1,5}$/, "");
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/.test(host)) {
    return false;
  }
  try {
    const parsed = new URL(u);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

/** Completa https:// si falta ($normalizarUrl de empresas.php). */
export const normalizarUrl = (v: unknown): string => {
  const u = text(v);
  if (!u) return "";
  return /^https?:\/\//i.test(u) ? u : `https://${u.replace(/^\/+/, "")}`;
};

/** Instagram: link completo, dominio sin esquema o solo el usuario (@underc0de → link al perfil). */
export const normalizarInstagram = (v: unknown): string => {
  const ig = text(v);
  if (ig && !/^https?:\/\//i.test(ig) && !ig.includes(".")) {
    return `https://instagram.com/${ig.replace(/^[@/]+/, "")}`;
  }
  return normalizarUrl(ig);
};

const maxLen = (errors: string[], value: string, max: number, label: string) => {
  if (value.length > max) errors.push(`${label} puede tener hasta ${max} caracteres.`);
};

/* ---------- Empresas ------------------------------------------------- */

export type EmpresaInput = {
  nombre: string;
  encargado: string;
  telefono: string;
  web: string | null;
  instagram: string | null;
  contactada: boolean;
  realizaDonacion: boolean;
  tipoDonacionId: number | null;
  tipoAcuerdo: string | null;
};

export const parseEmpresaInput = (body: any): EmpresaInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const nombre = text(b.nombre);
  const encargado = text(b.encargado);
  const telefono = text(b.telefono);
  const web = normalizarUrl(b.web);
  const instagram = normalizarInstagram(b.instagram);
  const contactada = toBool(b.contactada);
  const realizaDonacion = toBool(b.realizaDonacion);
  let tipoDonacionId = optionalId(b.tipoDonacionId, errors, "El tipo de donación no es válido.");
  const tipoAcuerdo = text(b.tipoAcuerdo);
  // Si no realiza donación, el tipo no aplica.
  if (!realizaDonacion) {
    tipoDonacionId = null;
    const i = errors.indexOf("El tipo de donación no es válido.");
    if (i >= 0) errors.splice(i, 1);
  }

  if (!nombre) errors.push("El nombre de la empresa es obligatorio.");
  else maxLen(errors, nombre, 150, "El nombre de la empresa");
  if (!encargado) errors.push("El nombre del encargado es obligatorio.");
  else maxLen(errors, encargado, 150, "El nombre del encargado");
  if (!telefono) errors.push("El teléfono es obligatorio.");
  else maxLen(errors, telefono, 50, "El teléfono");
  if (web && !urlValida(web)) errors.push("La URL de la página web no es válida.");
  if (instagram && !urlValida(instagram)) errors.push("El link de Instagram no es válido.");
  if (realizaDonacion && !tipoDonacionId && !errors.includes("El tipo de donación no es válido.")) {
    errors.push("Elegí el tipo de donación (la empresa está marcada como que realiza donación).");
  }
  maxLen(errors, tipoAcuerdo, 65000, "El tipo de acuerdo");
  if (errors.length) throw new ModuloInputError(ERROR_CODES.GEM_INVALID_INPUT, errors);
  return {
    nombre,
    encargado,
    telefono,
    web: web || null,
    instagram: instagram || null,
    contactada,
    realizaDonacion,
    tipoDonacionId,
    tipoAcuerdo: tipoAcuerdo || null,
  };
};

export type EmpresaFilters = {
  q: string | null;
  contactada: boolean | null;
  realizaDonacion: boolean | null;
  tipoDonacionId: number | null;
};

const searchText = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s.slice(0, 100) : null;
};

/** "1" / "0" → booleano; cualquier otra cosa se ignora (como in_array($f, ['0','1'])). */
const filtroSiNo = (v: unknown): boolean | null => (v === "1" ? true : v === "0" ? false : null);

export const parseEmpresaFilters = (query: any): EmpresaFilters => {
  const q = query ?? {};
  return {
    q: searchText(q.q),
    contactada: filtroSiNo(q.contactada),
    realizaDonacion: filtroSiNo(q.realizaDonacion),
    tipoDonacionId: toId(q.tipoDonacionId),
  };
};

/* ---------- Pasantes ------------------------------------------------- */

export const PRACTICAS = ["profesional", "solidaria"] as const;
export type TipoPractica = (typeof PRACTICAS)[number];

export type PasanteInput = {
  nombreApellido: string;
  telefono: string;
  email: string | null;
  institutoId: number | null;
  tipoPractica: TipoPractica;
  insercionLaboral: boolean;
};

export const parsePasanteInput = (body: any): PasanteInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const nombreApellido = text(b.nombreApellido);
  const telefono = text(b.telefono);
  const email = text(b.email);
  const institutoId = optionalId(b.institutoId, errors, "La institución no es válida.");
  // Como PHP: un tipo de práctica desconocido queda en "profesional".
  const tipoPractica: TipoPractica = PRACTICAS.includes(b.tipoPractica) ? b.tipoPractica : "profesional";

  if (!nombreApellido) errors.push("El nombre y apellido es obligatorio.");
  else maxLen(errors, nombreApellido, 150, "El nombre y apellido");
  if (!telefono) errors.push("El teléfono es obligatorio.");
  else maxLen(errors, telefono, 50, "El teléfono");
  if (email && (email.length > 150 || !EMAIL_RE.test(email))) errors.push("El email no tiene un formato válido.");
  if (errors.length) throw new ModuloInputError(ERROR_CODES.GPS_INVALID_INPUT, errors);
  return {
    nombreApellido,
    telefono,
    email: email || null,
    institutoId,
    tipoPractica,
    insercionLaboral: toBool(b.insercionLaboral),
  };
};

export type PasanteFilters = {
  q: string | null;
  institutoId: number | null;
  tipoPractica: TipoPractica | null;
  insercionLaboral: boolean | null;
};

export const parsePasanteFilters = (query: any): PasanteFilters => {
  const q = query ?? {};
  return {
    q: searchText(q.q),
    institutoId: toId(q.institutoId),
    tipoPractica: PRACTICAS.includes(q.tipoPractica) ? q.tipoPractica : null,
    insercionLaboral: filtroSiNo(q.insercionLaboral),
  };
};

/* ---------- Pasantías ------------------------------------------------ */

export const MODALIDADES = ["presencial", "remoto", "hibrido"] as const;
export type Modalidad = (typeof MODALIDADES)[number];
export const ESTADOS_PASANTIA = ["programada", "en_curso", "finalizada"] as const;
export type EstadoPasantia = (typeof ESTADOS_PASANTIA)[number];

export type PasantiaInput = {
  pasanteId: number;
  empresaId: number;
  modalidad: Modalidad;
  fechaInicio: string;
  fechaFin: string | null;
  tieneSeguro: boolean;
  notas: string | null;
};

export const parsePasantiaInput = (body: any): PasantiaInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const pasanteId = toId(b.pasanteId);
  const empresaId = toId(b.empresaId);
  const modalidad: Modalidad = MODALIDADES.includes(b.modalidad) ? b.modalidad : "presencial";
  const fechaInicio = text(b.fechaInicio);
  const fechaFin = text(b.fechaFin);
  const notas = text(b.notas);

  if (!pasanteId) errors.push("Elegí el pasante.");
  if (!empresaId) errors.push("Elegí la empresa asignada.");
  if (!fechaInicio) errors.push("La fecha de inicio es obligatoria.");
  else if (!validYmd(fechaInicio)) errors.push("La fecha de inicio no es válida.");
  if (fechaFin && !validYmd(fechaFin)) errors.push("La fecha de fin no es válida.");
  else if (fechaFin && fechaInicio && validYmd(fechaInicio) && fechaFin < fechaInicio) {
    errors.push("La fecha de fin no puede ser anterior a la de inicio.");
  }
  maxLen(errors, notas, 65000, "Las notas");
  if (errors.length) throw new ModuloInputError(ERROR_CODES.GPN_INVALID_INPUT, errors);
  return {
    pasanteId: pasanteId as number,
    empresaId: empresaId as number,
    modalidad,
    fechaInicio,
    fechaFin: fechaFin || null,
    tieneSeguro: toBool(b.tieneSeguro),
    notas: notas || null,
  };
};

export type PasantiaFilters = {
  q: string | null;
  pasanteId: number | null;
  empresaId: number | null;
  estado: EstadoPasantia | null;
  tieneSeguro: boolean | null;
  modalidad: Modalidad | null;
};

export const parsePasantiaFilters = (query: any): PasantiaFilters => {
  const q = query ?? {};
  return {
    q: searchText(q.q),
    pasanteId: toId(q.pasanteId),
    empresaId: toId(q.empresaId),
    estado: ESTADOS_PASANTIA.includes(q.estado) ? q.estado : null,
    tieneSeguro: filtroSiNo(q.tieneSeguro),
    modalidad: MODALIDADES.includes(q.modalidad) ? q.modalidad : null,
  };
};

/** Estado calculado (pasantias.php): futura → programada; sin fin o fin ≥ hoy → en curso; si no, finalizada. */
export const estadoPasantia = (fechaInicio: string, fechaFin: string | null, hoy: string): EstadoPasantia => {
  if (fechaInicio > hoy) return "programada";
  if (!fechaFin || fechaFin >= hoy) return "en_curso";
  return "finalizada";
};

/* ---------- Publicaciones -------------------------------------------- */

export const MEDIOS = [
  "instagram",
  "facebook",
  "x",
  "linkedin",
  "discord",
  "telegram",
  "youtube",
  "web",
  "email",
  "whatsapp",
] as const;
export type Medio = (typeof MEDIOS)[number];
export const ESTADOS_PUBLICACION = ["pendiente", "programada", "publicada", "cancelada"] as const;
export type EstadoPublicacion = (typeof ESTADOS_PUBLICACION)[number];

export type PublicacionInput = {
  titulo: string;
  descripcion: string | null;
  medios: Medio[];
  estado: EstadoPublicacion;
  fechaPublicacion: string;
};

/** Lista de medios: array, o string separado por comas (multipart). Solo los conocidos, sin repetir y en el orden de MEDIOS (como un SET de MySQL). */
export const parseMedios = (v: unknown): Medio[] => {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  const set = new Set(raw.map((m) => (typeof m === "string" ? m.trim() : "")));
  return MEDIOS.filter((m) => set.has(m));
};

export const parsePublicacionInput = (body: any): PublicacionInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const titulo = text(b.titulo);
  const descripcion = text(b.descripcion);
  const medios = parseMedios(b.medios);
  const estado: EstadoPublicacion = ESTADOS_PUBLICACION.includes(b.estado) ? b.estado : "pendiente";
  const fechaPublicacion = text(b.fechaPublicacion);

  if (!titulo) errors.push("El título es obligatorio.");
  else maxLen(errors, titulo, 200, "El título");
  if (!medios.length) errors.push("Elegí al menos un medio o red social.");
  if (!fechaPublicacion) errors.push("La fecha estimada de publicación es obligatoria.");
  else if (!validYmd(fechaPublicacion)) errors.push("La fecha estimada de publicación no es válida.");
  maxLen(errors, descripcion, 65000, "La descripción");
  if (errors.length) throw new ModuloInputError(ERROR_CODES.GPB_INVALID_INPUT, errors);
  return { titulo, descripcion: descripcion || null, medios, estado, fechaPublicacion };
};

export type PublicacionFilters = { q: string | null; medio: Medio | null; estado: EstadoPublicacion | null };

export const parsePublicacionFilters = (query: any): PublicacionFilters => {
  const q = query ?? {};
  return {
    q: searchText(q.q),
    medio: MEDIOS.includes(q.medio) ? q.medio : null,
    estado: ESTADOS_PUBLICACION.includes(q.estado) ? q.estado : null,
  };
};
