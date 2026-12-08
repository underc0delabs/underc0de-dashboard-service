/**
 * Resumen público de PRO para la pantalla de suscripción de la app: cuántos miembros
 * PRO hay y cuánto cuesta. Lógica pura + caché en memoria con una sola consulta en vuelo.
 */

export interface ProSummary {
  /** Miembros PRO activos redondeados hacia abajo a la decena (se muestra "Más de N"). */
  members: number;
  /** null si el precio no está configurado o no es un número válido. */
  price: { amount: number; currency: "ARS"; period: "month" } | null;
  generatedAt: string;
}

/** Por debajo de este número no se muestra la cantidad (poca prueba social). */
export const MIN_MEMBERS_TO_SHOW = 20;

export const roundDownMembers = (count: unknown): number => {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < MIN_MEMBERS_TO_SHOW) return 0;
  return Math.floor(n / 10) * 10;
};

/** El precio sale de Environments.MERCADO_PAGO_PRICE (o del .env), igual que el checkout. */
export const parsePrice = (raw: unknown): ProSummary["price"] => {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) return null;
  const amount = Number(text);
  return amount > 0 ? { amount, currency: "ARS", period: "month" } : null;
};

export const buildProSummary = (
  raw: { proCount: unknown; priceRaw: unknown },
  now: Date,
): ProSummary => ({
  members: roundDownMembers(raw.proCount),
  price: parsePrice(raw.priceRaw),
  generatedAt: now.toISOString(),
});

export const createProSummaryCache = (
  fetchRaw: () => Promise<{ proCount: unknown; priceRaw: unknown }>,
  opts: { ttlMs: number; now?: () => Date },
) => {
  const now = opts.now ?? (() => new Date());
  let cached: { value: ProSummary; at: number } | null = null;
  let inFlight: Promise<ProSummary> | null = null;

  return async (): Promise<ProSummary> => {
    const t = now().getTime();
    if (cached && t - cached.at < opts.ttlMs) return cached.value;
    if (!inFlight) {
      inFlight = fetchRaw()
        .then((raw) => {
          const value = buildProSummary(raw, now());
          cached = { value, at: now().getTime() };
          return value;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    try {
      return await inFlight;
    } catch (error) {
      // Si la base falla, se sigue mostrando el último dato bueno.
      if (cached) return cached.value;
      throw error;
    }
  };
};
