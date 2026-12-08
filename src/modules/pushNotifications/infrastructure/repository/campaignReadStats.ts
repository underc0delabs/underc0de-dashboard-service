/**
 * Métricas de lectura de cada envío para el historial del panel.
 * - inboxCount: cuántas bandejas recibieron el aviso (una por destinatario).
 * - readCount: cuántas de esas ya se leyeron (abrió la push o la tocó en la bandeja).
 * - readRate: porcentaje leído sobre inboxCount (null si no hubo destinatarios).
 */
export type ReadStats = { inboxCount: number; readCount: number; readRate: number | null };

export type ReadStatsRow = { campaignId: unknown; inboxCount: unknown; readCount: unknown };

const toCount = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** Ids enteros positivos y sin repetir de la página del historial. */
export const campaignIdsOf = (items: Array<{ id?: unknown }>): number[] =>
  Array.from(
    new Set(
      items
        .map((item) => Number(item?.id))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  );

export const buildReadStatsMap = (rows: ReadStatsRow[]): Map<number, ReadStats> => {
  const map = new Map<number, ReadStats>();
  for (const row of rows) {
    const id = Number(row.campaignId);
    if (!Number.isInteger(id) || id <= 0) continue;
    const inboxCount = toCount(row.inboxCount);
    const readCount = Math.min(toCount(row.readCount), inboxCount);
    map.set(id, {
      inboxCount,
      readCount,
      readRate: inboxCount > 0 ? Math.round((readCount / inboxCount) * 1000) / 10 : null,
    });
  }
  return map;
};

export const EMPTY_READ_STATS: ReadStats = { inboxCount: 0, readCount: 0, readRate: null };
