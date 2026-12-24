/**
 * Importación de institutos, tipos de donación, proveedores, speakers y merchandising desde el
 * sistema viejo (MySQL undercom_bd). Parte pura: cómo se convierte cada fila. La aplica
 * infrastructure/catalogosImporter.ts dentro de la transacción de legacyImporter.ts.
 *
 * Los datos se copian tal cual (recortados al largo de la columna); no se revalidan: lo que el
 * sistema viejo aceptó se conserva. Cada fila guarda su id viejo en legacyId.
 */
import { cleanText } from "./legacyImport.js";

export type LegacyRow = Record<string, unknown> & { id: number | string };

export type LegacyCatalogos = {
  institutos?: LegacyRow[];
  tipos_donacion?: LegacyRow[];
  proveedores?: LegacyRow[];
  speakers?: LegacyRow[];
  merchandising?: LegacyRow[];
};

export type ImportContext = {
  /** id de staff en gestión → id en GestionStaff. */
  staffMap: Map<number, number>;
};

export type CatalogoImportSpec = {
  /** Lista del export. */
  source: keyof LegacyCatalogos;
  table: string;
  columns: string[];
  map: (r: LegacyRow, ctx: ImportContext) => Record<string, string | number | null>;
};

const txt = (v: unknown, max: number): string | null => {
  const s = cleanText(v);
  return s === null ? null : s.slice(0, max);
};
/** Columna NOT NULL: nunca null (en MySQL también lo era). */
const req = (v: unknown, max: number): string => txt(v, max) ?? "";

export const legacyImporte = (v: unknown): string | null => {
  const s = cleanText(v);
  if (s === null) return null;
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? n.toFixed(2) : null;
};

export const legacyCantidad = (v: unknown): number => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 && n <= 2147483647 ? n : 0;
};

const oneOf = <T extends string>(v: unknown, list: readonly T[], def: T): T =>
  (list as readonly string[]).includes(String(v)) ? (String(v) as T) : def;

export const CATALOGO_IMPORTS: CatalogoImportSpec[] = [
  {
    source: "institutos",
    table: "GestionInstitutos",
    columns: ["nombre", "referente", "telefono", "email"],
    map: (r) => ({
      nombre: req(r.nombre, 150),
      referente: txt(r.referente, 150),
      telefono: txt(r.telefono, 50),
      email: txt(r.email, 150),
    }),
  },
  {
    source: "tipos_donacion",
    table: "GestionTiposDonacion",
    columns: ["tipo", "importe", "intercambio", "notas"],
    map: (r) => ({
      tipo: req(r.tipo, 120),
      importe: legacyImporte(r.importe),
      intercambio: txt(r.intercambio, 255),
      notas: cleanText(r.notas),
    }),
  },
  {
    source: "proveedores",
    table: "GestionProveedores",
    columns: ["nombre", "responsable", "telefono", "email", "web", "instagram", "productos", "pais", "provincia"],
    map: (r) => ({
      nombre: req(r.nombre, 150),
      responsable: txt(r.responsable, 150),
      telefono: txt(r.telefono, 50),
      email: txt(r.email, 150),
      web: txt(r.web, 255),
      instagram: txt(r.instagram, 255),
      productos: cleanText(r.productos),
      pais: txt(r.pais, 100),
      provincia: txt(r.provincia, 100),
    }),
  },
  {
    source: "speakers",
    table: "GestionSpeakers",
    columns: ["nombreApellido", "temas", "modalidad", "tipoCharla"],
    map: (r) => ({
      nombreApellido: req(r.nombre_apellido, 150),
      temas: cleanText(r.temas),
      modalidad: oneOf(r.modalidad, ["presencial", "virtual", "ambos"] as const, "presencial"),
      tipoCharla: oneOf(r.tipo_charla, ["tecnica", "soft"] as const, "tecnica"),
    }),
  },
  {
    source: "merchandising",
    table: "GestionMerchandising",
    columns: ["producto", "cantidad", "responsableId"],
    map: (r, ctx) => {
      const legacy = r.responsable_id === null || r.responsable_id === undefined ? null : Number(r.responsable_id);
      return {
        producto: req(r.producto, 150),
        cantidad: legacyCantidad(r.cantidad),
        responsableId: legacy === null ? null : ctx.staffMap.get(legacy) ?? null,
      };
    },
  },
];

/** Normaliza un valor de Postgres para comparar con el de la importación (decimal llega como texto). */
export const sameValue = (column: string, current: unknown, next: unknown): boolean => {
  if (current === null || current === undefined) return next === null;
  if (next === null) return false;
  if (column === "importe") return Number(current).toFixed(2) === String(next);
  if (typeof next === "number") return Number(current) === next;
  return String(current) === String(next);
};
