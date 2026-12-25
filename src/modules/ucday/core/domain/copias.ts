import { nombreClave } from "./comparativo.js";

/**
 * Qué se copia de una edición a otra (nueva edición "reutilizando datos" o "Traer de otra edición").
 * Solo los datos de CONTACTO; todo lo que es de la edición (confirmación, área, stand, pago,
 * ingresos, publicado en redes, remera, equipo de las áreas) arranca de cero.
 */
export type EntidadCopiable = "empresas" | "staff";

export const COLUMNAS_COPIA: Record<EntidadCopiable, readonly string[]> = {
  // + logo (se duplica el archivo: cada fila tiene el suyo y se borra con ella).
  empresas: ["nombre", "responsable", "telefono", "web", "instagram", "a_que_se_dedican", "es_empresa_amiga", "es_polo_tic"],
  staff: ["nombre", "contacto", "notas", "es_voluntario", "necesita_seguro"],
};

export const entidadCopiable = (raw: unknown): EntidadCopiable | null => (raw === "empresas" || raw === "staff" ? raw : null);

export const MAX_IDS_COPIA = 5000;

export type FilaFuente = {
  id: number;
  origen_id: number | null;
  nombre: string;
  [col: string]: unknown;
};

/** Raíz de la identidad para la copia: la fila original de la que salió (o ella misma). */
export const raizDe = (f: { id: number; origen_id: number | null }) => (f.origen_id ?? f.id);

/**
 * Cuáles filas de la fuente ya están en el destino (misma raíz o mismo nombre normalizado) y
 * cuáles se copian. Tampoco se copian dos veces dentro del mismo lote.
 */
export const planCopia = <T extends FilaFuente>(fuente: T[], destino: Array<{ id: number; origen_id: number | null; nombre: string }>) => {
  const raices = new Set<number>();
  const nombres = new Set<string>();
  for (const d of destino) {
    raices.add(raizDe(d));
    raices.add(d.id);
    const k = nombreClave(d.nombre);
    if (k) nombres.add(k);
  }
  const copiar: T[] = [];
  const omitidas: T[] = [];
  for (const f of fuente) {
    const k = nombreClave(f.nombre);
    if (raices.has(raizDe(f)) || (k && nombres.has(k))) {
      omitidas.push(f);
      continue;
    }
    copiar.push(f);
    raices.add(raizDe(f));
    if (k) nombres.add(k);
  }
  return { copiar, omitidas };
};

/** ids elegidos en el panel: enteros positivos, sin repetir, con tope. */
export const parseIds = (raw: unknown): number[] | null => {
  if (!Array.isArray(raw)) return null;
  const out = new Set<number>();
  for (const v of raw.slice(0, MAX_IDS_COPIA + 1)) {
    const n = typeof v === "number" ? v : Number.parseInt(String(v), 10);
    if (!Number.isInteger(n) || n <= 0 || n > 2147483647 || String(n) !== String(v).trim()) return null;
    out.add(n);
  }
  if (out.size > MAX_IDS_COPIA) return null;
  return [...out];
};
