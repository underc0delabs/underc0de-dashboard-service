/**
 * Cálculos puros de las métricas de uso (DAU/WAU/MAU, retención por cohorte, ratios).
 * Las consultas devuelven conteos agregados; acá se arman series, porcentajes y se decide
 * qué cohortes ya son "maduras". Fechas como YYYY-MM-DD (día argentino).
 */

export const addDays = (dateKey: string, days: number): string => {
  const [y, m, d] = dateKey.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
};

/** Porcentaje con un decimal; null si no hay denominador. */
export const pct = (numerator: number, denominator: number): number | null =>
  denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null;

/** Los últimos `days` días terminando en `today` (inclusive), con 0 donde no hubo actividad. */
export const fillDailySeries = (
  today: string,
  days: number,
  rows: Array<{ date: string; users: number }>
): Array<{ date: string; users: number }> => {
  const map = new Map(rows.map((r) => [r.date, r.users]));
  const out: Array<{ date: string; users: number }> = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = addDays(today, -i);
    out.push({ date, users: map.get(date) ?? 0 });
  }
  return out;
};

/** Ventanas de retención (días desde el alta, inclusive). */
export const RETENTION_WINDOWS = {
  d7: { from: 7, to: 13 },
  d30: { from: 30, to: 36 },
} as const;

export type CohortRow = {
  /** Lunes de la semana de alta (YYYY-MM-DD). */
  cohort: string;
  size: number;
  /** Usuarios con actividad entre el día 7 y el 13 desde su alta. */
  d7: number;
  /** Usuarios con actividad entre el día 30 y el 36 desde su alta. */
  d30: number;
};

export type CohortRetention = {
  cohort: string;
  size: number;
  d7: number | null;
  d7Pct: number | null;
  d30: number | null;
  d30Pct: number | null;
};

/**
 * Una cohorte semanal es medible para Dn si:
 *  - empezó cuando ya se registraba actividad (cohort >= trackingStart), y
 *  - la ventana del último usuario de la semana (alta el domingo = cohort + 6) ya cerró.
 * Si no, el valor es null (no 0): evita mostrar retención falsa.
 */
export const buildRetention = (
  rows: CohortRow[],
  today: string,
  trackingStart: string | null
): { cohorts: CohortRetention[]; d7Avg: number | null; d30Avg: number | null } => {
  const measurable = (cohort: string, windowEnd: number) =>
    trackingStart != null && cohort >= trackingStart && addDays(cohort, 6 + windowEnd) < today;

  let d7Base = 0;
  let d7Hits = 0;
  let d30Base = 0;
  let d30Hits = 0;
  const cohorts = [...rows]
    .sort((a, b) => a.cohort.localeCompare(b.cohort))
    .map((r) => {
      const ok7 = measurable(r.cohort, RETENTION_WINDOWS.d7.to) && r.size > 0;
      const ok30 = measurable(r.cohort, RETENTION_WINDOWS.d30.to) && r.size > 0;
      if (ok7) {
        d7Base += r.size;
        d7Hits += r.d7;
      }
      if (ok30) {
        d30Base += r.size;
        d30Hits += r.d30;
      }
      return {
        cohort: r.cohort,
        size: r.size,
        d7: ok7 ? r.d7 : null,
        d7Pct: ok7 ? pct(r.d7, r.size) : null,
        d30: ok30 ? r.d30 : null,
        d30Pct: ok30 ? pct(r.d30, r.size) : null,
      };
    });
  // Promedio ponderado por tamaño de cohorte.
  return { cohorts, d7Avg: pct(d7Hits, d7Base), d30Avg: pct(d30Hits, d30Base) };
};

/**
 * Participación en sorteos por mes: usuarios únicos que participaron / MAU del mes calendario.
 * Los meses anteriores al inicio del registro de actividad quedan en null (no hay MAU confiable).
 */
export const buildRaffleParticipation = (
  months: string[],
  participants: Array<{ month: string; users: number }>,
  monthlyActive: Array<{ month: string; users: number }>,
  trackingStart: string | null
) => {
  const p = new Map(participants.map((r) => [r.month, r.users]));
  const a = new Map(monthlyActive.map((r) => [r.month, r.users]));
  const trackingMonth = trackingStart ? trackingStart.slice(0, 7) : null;
  return months.map((month) => {
    const participantsCount = p.get(month) ?? 0;
    const mau = a.get(month) ?? 0;
    const tracked = trackingMonth != null && month >= trackingMonth;
    return {
      month,
      participants: participantsCount,
      mau: tracked ? mau : null,
      rate: tracked ? pct(participantsCount, mau) : null,
    };
  });
};

/** DAU promedio de los últimos `n` días completos (excluye hoy, que está en curso). */
export const averageCompletedDays = (series: Array<{ users: number }>, n: number): number | null => {
  const completed = series.slice(0, -1).slice(-n);
  if (!completed.length) return null;
  return Math.round((completed.reduce((s, d) => s + d.users, 0) / completed.length) * 10) / 10;
};

/** Usuarios PRO que además estuvieron activos (intersección de ids). */
export const countIntersection = (a: Iterable<number>, b: Iterable<number>): number => {
  const set = new Set(a);
  let n = 0;
  for (const id of new Set(b)) if (set.has(id)) n += 1;
  return n;
};

/** Lunes (inicio de semana ISO, como date_trunc('week')) del día dado. */
export const mondayOf = (dateKey: string): string => {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = domingo
  return addDays(dateKey, -((dow + 6) % 7));
};
