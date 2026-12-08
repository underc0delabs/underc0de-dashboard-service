/**
 * Registro de "el usuario X estuvo activo hoy" con caché en memoria: como mucho una
 * escritura por usuario por día y por proceso. Es lógica pura (la escritura se inyecta)
 * para poder testearla sin base.
 */
export const ACTIVITY_TZ = "America/Argentina/Buenos_Aires";

/** Fecha YYYY-MM-DD de `now` en la zona horaria dada. */
export const dateKeyIn = (now: Date, timeZone: string = ACTIVITY_TZ): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
};

export type DailyActivityWriter = (userId: number, date: string) => Promise<void>;

export interface DailyActivityRecorder {
  /** Registra la actividad de hoy. Nunca rechaza: los errores se loguean y se reintenta en el próximo request. */
  record(userId: number | string): Promise<void>;
  /** Tamaño de la caché (para tests/diagnóstico). */
  cacheSize(): number;
}

export const createDailyActivityRecorder = (options: {
  write: DailyActivityWriter;
  now?: () => Date;
  timeZone?: string;
  onError?: (error: unknown) => void;
}): DailyActivityRecorder => {
  const now = options.now ?? (() => new Date());
  const timeZone = options.timeZone ?? ACTIVITY_TZ;
  const onError =
    options.onError ??
    ((error: unknown) =>
      console.warn("[UserDailyActivity] no se pudo registrar:", (error as any)?.message ?? error));

  // Solo guarda el día en curso: al cambiar de día se vacía, así la memoria queda acotada
  // a los usuarios activos de hoy.
  let currentDay = "";
  const seen = new Map<number, Promise<void>>();

  return {
    record(rawUserId) {
      const userId = Number(rawUserId);
      if (!Number.isInteger(userId) || userId <= 0) return Promise.resolve();
      const day = dateKeyIn(now(), timeZone);
      if (day !== currentDay) {
        currentDay = day;
        seen.clear();
      }
      const pending = seen.get(userId);
      if (pending) return pending;
      const p = options.write(userId, day).catch((error) => {
        // Si falló, sacarlo de la caché para que el próximo request lo reintente.
        if (seen.get(userId) === p) seen.delete(userId);
        onError(error);
      });
      seen.set(userId, p);
      return p;
    },
    cacheSize: () => seen.size,
  };
};
