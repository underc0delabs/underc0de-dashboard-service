/**
 * Cotización del dólar de Underc0de Day (includes/dolar.php). Global (no por edición).
 * Claves en ucday_config:
 *   dolar_modo            'auto' | 'manual' (por defecto manual)
 *   dolar_tipo            oficial | blue | bolsa | contadoconliqui | tarjeta | mayorista | cripto
 *   cotizacion_dolar      valor en pesos (lo usan el dashboard y el asistente)
 *   dolar_actualizado     fecha/hora (ISO) de la última actualización automática exitosa
 *   dolar_ultimo_intento  fecha/hora (ISO) del último intento (exitoso o no)
 */
export const DOLAR_TIPOS: Record<string, string> = {
  oficial: "Oficial",
  blue: "Blue",
  bolsa: "MEP / Bolsa",
  contadoconliqui: "Contado con liqui",
  tarjeta: "Tarjeta",
  mayorista: "Mayorista",
  cripto: "Cripto",
};

export const STALE_MS = 6 * 3600 * 1000;
export const ENFRIAMIENTO_MS = 10 * 60 * 1000;

export type DolarConfig = Partial<Record<"dolar_modo" | "dolar_tipo" | "cotizacion_dolar" | "dolar_actualizado" | "dolar_ultimo_intento", string | null>>;

export type DolarEstado = {
  modo: "auto" | "manual";
  tipo: string;
  tipoNombre: string;
  valor: number;
  actualizado: string | null;
  /** Hay que refrescar (solo tiene sentido en modo auto). */
  stale: boolean;
  tipos: Record<string, string>;
};

export const tipoValido = (t: unknown): string =>
  typeof t === "string" && Object.prototype.hasOwnProperty.call(DOLAR_TIPOS, t) ? t : "oficial";

const ms = (s: string | null | undefined): number | null => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
};

/** dolar_estado(): stale = nunca o hace más de 6 h; pero no si hubo un intento hace menos de 10 min. */
export const estadoDolar = (c: DolarConfig, now = Date.now()): DolarEstado => {
  const modo = c.dolar_modo === "auto" ? "auto" : "manual";
  const tipo = tipoValido(c.dolar_tipo);
  const actualizado = c.dolar_actualizado || null;
  const t = ms(actualizado);
  let stale = t === null || now - t > STALE_MS;
  if (stale) {
    const ti = ms(c.dolar_ultimo_intento);
    if (ti !== null && now - ti < ENFRIAMIENTO_MS) stale = false;
  }
  const valor = Number(c.cotizacion_dolar ?? 0);
  return {
    modo,
    tipo,
    tipoNombre: DOLAR_TIPOS[tipo],
    valor: Number.isFinite(valor) && valor > 0 ? valor : 0,
    actualizado,
    stale: modo === "auto" && stale,
    tipos: DOLAR_TIPOS,
  };
};

/** Venta de DolarApi: { venta: number > 0 } → valor redondeado a 2 decimales. */
export const leerDolarApi = (j: any): number | null => {
  const v = j && typeof j === "object" ? Number(j.venta) : NaN;
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
};

/** Bluelytics (solo oficial y blue): { oficial|blue: { value_sell } }. */
export const leerBluelytics = (j: any, tipo: string): number | null => {
  if (tipo !== "oficial" && tipo !== "blue") return null;
  const v = Number(j?.[tipo]?.value_sell);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
};

export type HttpGetJson = (url: string) => Promise<unknown | null>;

/** dolar_fetch(): DolarApi primero; si falla, Bluelytics (solo oficial/blue). */
export const consultarDolar = async (tipoRaw: string, get: HttpGetJson): Promise<{ valor: number; fuente: string } | null> => {
  const tipo = tipoValido(tipoRaw);
  const a = leerDolarApi(await get(`https://dolarapi.com/v1/dolares/${tipo}`).catch(() => null));
  if (a !== null) return { valor: a, fuente: "DolarApi" };
  if (tipo === "oficial" || tipo === "blue") {
    const b = leerBluelytics(await get("https://api.bluelytics.com.ar/v2/latest").catch(() => null), tipo);
    if (b !== null) return { valor: b, fuente: "Bluelytics" };
  }
  return null;
};
