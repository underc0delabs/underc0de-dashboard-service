import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { columnasDe, type Campo, type Entidad } from "./entidades.js";

/**
 * Normalización y validación de valores de Underc0de Day (normalize_value / validate_input /
 * uc_parse_decimal de PHP), con lo que el sistema viejo no validaba: enums contra su lista,
 * ids con formato, montos y espacios no negativos, fechas reales y largo máximo.
 */
export class UcdayInputError extends CodedError {
  constructor(public readonly errors: string[]) {
    super(ERROR_CODES.UDY_INVALID_INPUT, errors.join(" "), 400, "UcdayInputError");
  }
}

const MAX_INT = 2147483647;
/** numeric(15,2): hasta 13 dígitos enteros. */
const MAX_MONEY = 9999999999999.99;

/** Entero positivo (id) o null. */
export const toId = (v: unknown): number | null => {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  const n = Number(s);
  return n <= MAX_INT ? n : null;
};

/**
 * uc_parse_decimal: acepta "1500.5", "1.500,50", "1500,5", "1.234.567", "1,234.56".
 * Si hay coma y punto, el decimal es el de más a la derecha; una sola coma = decimal; varias comas
 * o varios puntos = miles; un solo punto = decimal. Vacío o no numérico → 0 (o NaN con `estricto`).
 */
export const parseDecimal = (raw: unknown, estricto = false): number => {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : estricto ? NaN : 0;
  let s = String(raw ?? "").trim();
  if (s === "") return 0;
  s = s.replace(/[^0-9,.\-]/g, "");
  if (s === "" || s === "-") return estricto ? NaN : 0;
  const coma = s.includes(",");
  const punto = s.includes(".");
  if (coma && punto) {
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
  } else if (coma) {
    s = (s.match(/,/g) ?? []).length === 1 ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if (punto && (s.match(/\./g) ?? []).length > 1) {
    s = s.replace(/\./g, "");
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return estricto ? NaN : 0;
  return Number(s);
};

const VERDADERO = new Set(["1", "si", "sí", "true", "x", "yes", "verdadero", "on"]);

/** Bool como PHP: 1, si, sí, true, x, yes, verdadero (sin distinguir mayúsculas); el resto, falso. */
export const parseBool = (v: unknown): boolean => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return VERDADERO.has(v.trim().toLowerCase());
  return false;
};

export const fechaValida = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/**
 * Fecha de un import: "AAAA-MM-DD…", "d/m/aaaa", "d-m-aaaa" o número de serie de Excel
 * (el sistema viejo guardaba "45123" tal cual: bug 16). Otra cosa → null (inválida).
 */
export const normalizarFecha = (raw: unknown): string | null => {
  if (typeof raw === "number" || (typeof raw === "string" && /^\d{4,5}(\.\d+)?$/.test(raw.trim()))) {
    const n = Math.floor(Number(raw));
    if (n >= 20000 && n <= 80000) {
      // Serie de Excel (sistema 1900, con el 29/2/1900 ficticio): día 25569 = 1970-01-01.
      return new Date((n - 25569) * 86400000).toISOString().slice(0, 10);
    }
    return null;
  }
  const s = String(raw ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return fechaValida(`${m[1]}-${m[2]}-${m[3]}`) ? `${m[1]}-${m[2]}-${m[3]}` : null;
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (m) {
    const f = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return fechaValida(f) ? f : null;
  }
  return null;
};

export type ValoresEntidad = Record<string, unknown>;

const vacio = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/**
 * Valor normalizado de un campo, o un mensaje de error. Para fk devuelve el id (la existencia en
 * la edición la revisa el servicio).
 */
export const normalizarCampo = (f: Campo, raw: unknown): { value: unknown } | { error: string } => {
  const req = () => ({ error: `El campo «${f.label}» es obligatorio.` });
  switch (f.type) {
    case "bool":
      return { value: parseBool(raw) };
    case "int": {
      if (vacio(raw)) return f.required ? req() : { value: Number(f.default ?? 0) };
      const s = String(raw).trim();
      if (!/^\d{1,9}$/.test(s)) return { error: `«${f.label}» tiene que ser un número entero de 0 en adelante.` };
      return { value: Number(s) };
    }
    case "money":
    case "money_usd": {
      if (vacio(raw)) return f.required ? req() : { value: 0 };
      const n = parseDecimal(raw, true);
      if (!Number.isFinite(n)) return { error: `«${f.label}» no es un monto válido.` };
      if (n < 0) return { error: `«${f.label}» no puede ser negativo.` };
      if (n > MAX_MONEY) return { error: `«${f.label}» es demasiado grande.` };
      return { value: Math.round(n * 100) / 100 };
    }
    case "date": {
      if (vacio(raw)) return f.required ? req() : { value: null };
      const s = String(raw).trim();
      if (!fechaValida(s)) return { error: `La fecha de «${f.label}» no es válida.` };
      return { value: s };
    }
    case "enum": {
      if (vacio(raw)) return f.required ? req() : { value: f.default ?? null };
      const s = String(raw).trim();
      if (!f.options?.includes(s)) return { error: `El valor de «${f.label}» no es válido.` };
      return { value: s };
    }
    case "fk": {
      if (vacio(raw)) return f.required ? req() : { value: null };
      const id = toId(raw);
      if (id === null) return { error: `«${f.label}» no es válido.` };
      return { value: id };
    }
    case "text":
    case "textarea": {
      if (raw !== undefined && raw !== null && typeof raw !== "string" && typeof raw !== "number") {
        return { error: `«${f.label}» no es válido.` };
      }
      const s = vacio(raw) ? "" : String(raw).trim();
      if (!s) return f.required ? req() : { value: null };
      if (f.max && s.length > f.max) return { error: `«${f.label}» puede tener hasta ${f.max} caracteres.` };
      return { value: s };
    }
    default:
      return { value: null };
  }
};

/** Ids sin repetir (multiselect). Lo que no es id es un error. */
export const parseIds = (f: Campo, raw: unknown): { value: number[] } | { error: string } => {
  if (vacio(raw)) return { value: [] };
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [raw];
  if (list.length > 500) return { error: `«${f.label}»: demasiados elementos.` };
  const out: number[] = [];
  for (const item of list) {
    if (vacio(item)) continue;
    const id = toId(item);
    if (id === null) return { error: `«${f.label}» no es válido.` };
    if (!out.includes(id)) out.push(id);
  }
  return { value: out };
};

export type DatosEntidad = { columnas: Record<string, unknown>; multi: Record<string, number[]> };

/**
 * Lee el body de un alta/edición: SOLO los campos de la entidad (mass assignment imposible). En
 * edición se reescriben todos los campos, como save_record (un bool que no viene queda en falso).
 */
export const parseEntidad = (e: Entidad, body: any): DatosEntidad => {
  const b = body && typeof body === "object" ? body : {};
  const errors: string[] = [];
  const columnas: Record<string, unknown> = {};
  const multi: Record<string, number[]> = {};
  for (const f of columnasDe(e)) {
    const r = normalizarCampo(f, b[f.name]);
    if ("error" in r) errors.push(r.error);
    else columnas[f.name] = r.value;
  }
  for (const f of e.fields.filter((x) => x.type === "multiselect_fk")) {
    const r = parseIds(f, b[f.name]);
    if ("error" in r) errors.push(r.error);
    else multi[f.name] = r.value;
  }
  if (errors.length) throw new UcdayInputError(errors);
  return { columnas, multi };
};

/* ---------- Formato (export, igual que export_value de PHP) ---------- */

/** "1.234,56" */
export const formatoMonto = (v: unknown): string => {
  const n = Number(v ?? 0);
  const [ent, dec] = Math.abs(Number.isFinite(n) ? n : 0)
    .toFixed(2)
    .split(".");
  return `${n < 0 ? "-" : ""}${ent.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${dec}`;
};

/** "AAAA-MM-DD" → "dd/mm/aaaa" */
export const formatoFecha = (v: unknown): string => {
  const s = String(v ?? "");
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
};

/** Encabezado comparable (norm_header): minúsculas, sin acentos, no alfanumérico → espacio. */
export const normHeader = (s: unknown): string =>
  String(s ?? "")
    .toLowerCase()
    .trim()
    .replace(/[áàä]/g, "a")
    .replace(/[éèë]/g, "e")
    .replace(/[íìï]/g, "i")
    .replace(/[óòö]/g, "o")
    .replace(/[úùü]/g, "u")
    .replace(/ñ/g, "n")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Patrón para ILIKE con el texto literal (escapa \, % y _). */
export const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
