import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { toId } from "./gestionInput.js";

/**
 * Validación de institutos, tipos de donación, proveedores, speakers y merchandising: mismas
 * reglas que institutos.php, tipos_donacion.php, proveedores.php, speakers.php y
 * merchandising.php. Solo se leen los campos conocidos (nada de id, legacyId ni fechas).
 * Los largos máximos son los de las columnas de MySQL.
 */
export class CatalogoInputError extends CodedError {
  constructor(public readonly errors: string[]) {
    super(ERROR_CODES.GCA_INVALID_INPUT, errors.join(" "), 400, "CatalogoInputError");
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_INT = 2147483647;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/** Texto opcional con largo máximo (null si viene vacío). */
const optional = (errors: string[], v: unknown, max: number | null, label: string): string | null => {
  const s = text(v);
  if (!s) return null;
  if (max !== null && s.length > max) errors.push(`${label} puede tener hasta ${max} caracteres.`);
  return s;
};

const required = (errors: string[], v: unknown, max: number, missing: string, label: string): string => {
  const s = text(v);
  if (!s) errors.push(missing);
  else if (s.length > max) errors.push(`${label} puede tener hasta ${max} caracteres.`);
  return s;
};

const email = (errors: string[], v: unknown): string | null => {
  const s = text(v);
  if (!s) return null;
  if (s.length > 150 || !EMAIL_RE.test(s)) errors.push("El email no tiene un formato válido.");
  return s;
};

const done = <T>(errors: string[], value: T): T => {
  if (errors.length) throw new CatalogoInputError(errors);
  return value;
};

/* ---------- Institutos ---------- */

export type InstitutoInput = { nombre: string; referente: string | null; telefono: string | null; email: string | null };

export const parseInstitutoInput = (body: any): InstitutoInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const nombre = required(errors, b.nombre, 150, "El nombre del instituto es obligatorio.", "El nombre del instituto");
  const referente = optional(errors, b.referente, 150, "El nombre del referente");
  const telefono = optional(errors, b.telefono, 50, "El teléfono");
  const mail = email(errors, b.email);
  return done(errors, { nombre, referente, telefono, email: mail });
};

/* ---------- Tipos de donación ---------- */

export type TipoDonacionInput = { tipo: string; importe: string | null; intercambio: string | null; notas: string | null };

/** Como is_numeric de PHP (con coma decimal aceptada, como tipos_donacion.php). */
const NUMERIC_RE = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const MAX_IMPORTE = 9999999999.99; // decimal(12,2)

/** Importe opcional: número >= 0 redondeado a 2 decimales, como texto ("1500.00"). */
export const parseImporte = (errors: string[], v: unknown): string | null => {
  const raw = typeof v === "number" ? String(v) : text(v);
  if (!raw) return null;
  const normalized = raw.replace(/,/g, ".");
  if (!NUMERIC_RE.test(normalized) || !Number.isFinite(Number(normalized)) || Number(normalized) < 0) {
    errors.push("El importe debe ser un número mayor o igual a 0.");
    return null;
  }
  const n = Math.round(Number(normalized) * 100) / 100;
  if (n > MAX_IMPORTE) {
    errors.push("El importe es demasiado grande.");
    return null;
  }
  return n.toFixed(2);
};

export const parseTipoDonacionInput = (body: any): TipoDonacionInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const tipo = required(errors, b.tipo, 120, "El tipo de donación es obligatorio.", "El tipo de donación");
  const importe = parseImporte(errors, b.importe);
  const intercambio = optional(errors, b.intercambio, 255, "El intercambio");
  const notas = optional(errors, b.notas, 65535, "El detalle");
  return done(errors, { tipo, importe, intercambio, notas });
};

/* ---------- Proveedores ---------- */

export type ProveedorInput = {
  nombre: string;
  responsable: string | null;
  telefono: string | null;
  email: string | null;
  web: string | null;
  instagram: string | null;
  productos: string | null;
  pais: string | null;
  provincia: string | null;
};

/** Completa https:// si falta (como $normalizarUrl de proveedores.php). */
export const normalizeUrl = (v: unknown): string => {
  const u = text(v);
  if (!u) return "";
  return /^https?:\/\//i.test(u) ? u : `https://${u.replace(/^\/+/, "")}`;
};

/** Link de Instagram: acepta el link completo, un dominio o solo el usuario (@tienda). */
export const normalizeInstagram = (v: unknown): string => {
  const ig = text(v);
  if (ig && !/^https?:\/\//i.test(ig) && !ig.includes(".")) {
    return `https://instagram.com/${ig.replace(/^[@/]+/, "")}`;
  }
  return normalizeUrl(ig);
};

/** Equivalente a FILTER_VALIDATE_URL para http(s): sin espacios y con host. */
export const isValidHttpUrl = (u: string): boolean => {
  if (/[\s<>"'`\\]/.test(u) || u.length > 255) return false;
  try {
    const url = new URL(u);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.hostname.startsWith(".");
  } catch {
    return false;
  }
};

/** Productos: uno por línea, sin líneas vacías (el listado los muestra como etiquetas). */
export const productList = (productos: string | null | undefined): string[] =>
  String(productos ?? "")
    .split(/\r\n|\r|\n/)
    .map((p) => p.trim())
    .filter(Boolean);

export const parseProveedorInput = (body: any): ProveedorInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const nombre = required(errors, b.nombre, 150, "El nombre del negocio es obligatorio.", "El nombre del negocio");
  const responsable = optional(errors, b.responsable, 150, "El responsable");
  const telefono = optional(errors, b.telefono, 50, "El teléfono");
  const mail = email(errors, b.email);
  const web = normalizeUrl(b.web);
  const instagram = normalizeInstagram(b.instagram);
  if (web && !isValidHttpUrl(web)) errors.push("La URL de la web no es válida.");
  if (instagram && !isValidHttpUrl(instagram)) errors.push("El link de Instagram no es válido.");
  const productos = optional(errors, b.productos, 65535, "La lista de productos");
  const pais = optional(errors, b.pais, 100, "El país");
  const provincia = optional(errors, b.provincia, 100, "La provincia");
  return done(errors, {
    nombre,
    responsable,
    telefono,
    email: mail,
    web: web || null,
    instagram: instagram || null,
    productos,
    pais,
    provincia,
  });
};

/* ---------- Speakers ---------- */

export const MODALIDADES = ["presencial", "virtual", "ambos"] as const;
export const TIPOS_CHARLA = ["tecnica", "soft"] as const;
export type Modalidad = (typeof MODALIDADES)[number];
export type TipoCharla = (typeof TIPOS_CHARLA)[number];
export type SpeakerInput = { nombreApellido: string; temas: string | null; modalidad: Modalidad; tipoCharla: TipoCharla };

export const parseSpeakerInput = (body: any): SpeakerInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const nombreApellido = required(errors, b.nombreApellido, 150, "El nombre y apellido es obligatorio.", "El nombre y apellido");
  const temas = optional(errors, b.temas, 65535, "Los temas");
  // Como speakers.php: un valor desconocido vuelve al de por defecto.
  const modalidad = (MODALIDADES as readonly string[]).includes(b.modalidad) ? (b.modalidad as Modalidad) : "presencial";
  const tipoCharla = (TIPOS_CHARLA as readonly string[]).includes(b.tipoCharla) ? (b.tipoCharla as TipoCharla) : "tecnica";
  return done(errors, { nombreApellido, temas, modalidad, tipoCharla });
};

/* ---------- Merchandising ---------- */

export type MerchandisingInput = { producto: string; cantidad: number; responsableId: number | null };

export const parseMerchandisingInput = (body: any): MerchandisingInput => {
  const b = body ?? {};
  const errors: string[] = [];
  const producto = required(errors, b.producto, 150, "El nombre del producto es obligatorio.", "El nombre del producto");
  // Si no viene, 0 (como merchandising.php); vacío o no entero es error.
  const rawCantidad = b.cantidad === undefined || b.cantidad === null ? "0" : text(b.cantidad);
  let cantidad = 0;
  if (!/^\d+$/.test(rawCantidad) || Number(rawCantidad) > MAX_INT) {
    errors.push("La cantidad debe ser un número entero mayor o igual a 0.");
  } else {
    cantidad = Number(rawCantidad);
  }
  let responsableId: number | null = null;
  if (b.responsableId !== undefined && b.responsableId !== null && b.responsableId !== "") {
    responsableId = toId(b.responsableId);
    if (responsableId === null) errors.push("El responsable no es válido.");
  }
  return done(errors, { producto, cantidad, responsableId });
};

/* ---------- Filtros de los listados (lo inválido se ignora, como en los GET del PHP) ---------- */

const searchText = (v: unknown, max = 100): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s.slice(0, max) : null;
};

export type SimpleFilters = { q: string | null };
export type ProveedorFilters = { q: string | null; pais: string | null; provincia: string | null };
export type SpeakerFilters = { q: string | null; modalidad: Modalidad | null; tipoCharla: TipoCharla | null };
export type MerchandisingFilters = { q: string | null; responsableId: number | null };

export const parseSimpleFilters = (query: any): SimpleFilters => ({ q: searchText((query ?? {}).q) });

export const parseProveedorFilters = (query: any): ProveedorFilters => {
  const q = query ?? {};
  return { q: searchText(q.q), pais: searchText(q.pais), provincia: searchText(q.provincia) };
};

export const parseSpeakerFilters = (query: any): SpeakerFilters => {
  const q = query ?? {};
  return {
    q: searchText(q.q),
    modalidad: (MODALIDADES as readonly string[]).includes(q.modalidad) ? q.modalidad : null,
    tipoCharla: (TIPOS_CHARLA as readonly string[]).includes(q.tipoCharla) ? q.tipoCharla : null,
  };
};

export const parseMerchandisingFilters = (query: any): MerchandisingFilters => {
  const q = query ?? {};
  return { q: searchText(q.q), responsableId: toId(q.responsableId) };
};
