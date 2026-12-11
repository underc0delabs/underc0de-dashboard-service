import { daysBetween, isDayString } from "./argentinaDay.js";

export interface StreakSummary {
  /** Días seguidos hasta hoy (o hasta ayer si hoy todavía no abrió la app). */
  current: number;
  /** Racha más larga registrada. */
  max: number;
  lastActiveDay: string | null;
  activeToday: boolean;
}

const normalizeDays = (days: Iterable<string>): string[] =>
  Array.from(new Set(Array.from(days).filter(isDayString))).sort();

/**
 * Días que cuentan para la racha: los días con actividad en la app y los días en que jugó
 * el reto del día (mandó al menos un intento, bien o mal). Por ahora suman las dos cosas,
 * así nadie pierde la racha con el cambio.
 */
export const streakDays = (
  activityDays: Iterable<string>,
  challengeDays: Iterable<string> = [],
): string[] => normalizeDays([...activityDays, ...challengeDays]);

/** Largo de cada tramo de días consecutivos, en orden. */
export const consecutiveRuns = (days: Iterable<string>): number[] => {
  const sorted = normalizeDays(days);
  const runs: number[] = [];
  let length = 0;
  let previous: string | null = null;
  for (const day of sorted) {
    if (previous && daysBetween(previous, day) === 1) {
      length += 1;
    } else {
      if (length > 0) runs.push(length);
      length = 1;
    }
    previous = day;
  }
  if (length > 0) runs.push(length);
  return runs;
};

/**
 * Racha actual y máxima a partir de los días con actividad ("YYYY-MM-DD" en
 * hora de Argentina). La racha actual sigue viva si el último día activo es
 * hoy o ayer: recién se corta cuando pasa un día entero sin abrir la app.
 */
export const computeStreaks = (
  days: Iterable<string>,
  today: string,
): StreakSummary => {
  const sorted = normalizeDays(days).filter((day) => day <= today);
  if (sorted.length === 0) {
    return { current: 0, max: 0, lastActiveDay: null, activeToday: false };
  }

  const runs = consecutiveRuns(sorted);
  const max = Math.max(...runs);
  const lastActiveDay = sorted[sorted.length - 1];
  const gap = daysBetween(lastActiveDay, today);
  const current = gap <= 1 ? runs[runs.length - 1] : 0;

  return {
    current,
    max,
    lastActiveDay,
    activeToday: lastActiveDay === today,
  };
};

/** Días que faltan para el próximo múltiplo de `size` (para mostrar "te faltan N días"). */
export const daysToNextMilestone = (current: number, size = 7): number =>
  size - (current % size);
