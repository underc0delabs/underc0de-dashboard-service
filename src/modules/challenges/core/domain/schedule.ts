import { addDays } from "../../../gamification/core/domain/argentinaDay.js";

/**
 * Programación diaria del reto (día = "YYYY-MM-DD" en hora de Argentina).
 *
 * El reto de cada día se elige una sola vez y se guarda en "ChallengeSchedule": así cargar
 * retos nuevos no cambia el reto de un día que ya empezó. La elección es determinística:
 * - El reto que se usó hace más tiempo (o nunca) va primero: se recorre todo el banco
 *   antes de repetir.
 * - Empates: por `rotationOrder` y después por id.
 * - Nunca el mismo reto que el día anterior (si hay más de uno).
 */
export interface ScheduleCandidate {
  id: number;
  rotationOrder: number;
}

export interface PickInput {
  candidates: ScheduleCandidate[];
  /** Último día en que salió cada reto ("YYYY-MM-DD"). */
  lastUsed: Map<number, string>;
  /** Reto del día anterior (si hubo). */
  previousId: number | null;
}

export const pickChallengeForDay = ({ candidates, lastUsed, previousId }: PickInput): number | null => {
  const unique = Array.from(new Map(candidates.map((c) => [c.id, c])).values());
  if (unique.length === 0) return null;
  const pool = unique.length > 1 ? unique.filter((c) => c.id !== previousId) : unique;
  const sorted = [...pool].sort((a, b) => {
    const la = lastUsed.get(a.id) ?? "";
    const lb = lastUsed.get(b.id) ?? "";
    if (la !== lb) return la < lb ? -1 : 1;
    return a.rotationOrder - b.rotationOrder || a.id - b.id;
  });
  return sorted[0]?.id ?? null;
};

/** Instante UTC en que empieza el día siguiente en Argentina (00:00 ART = 03:00 UTC). */
export const nextDayStartsAt = (day: string): Date =>
  new Date(`${addDays(day, 1)}T03:00:00.000Z`);
