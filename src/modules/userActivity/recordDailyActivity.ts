import { createDailyActivityRecorder } from "./core/dailyActivityRecorder.js";
import { insertDailyActivity } from "./infrastructure/UserDailyActivityRepository.js";

/**
 * Marca al usuario de la app como activo hoy (fecha en hora argentina) en la tabla
 * "UserDailyActivity" (PK userId + date).
 *
 * - Idempotente: se puede llamar en cada request; con la caché en memoria escribe como
 *   mucho una vez por usuario por día y por proceso, y el upsert tolera repetidos.
 * - Nunca rechaza: si la base falla lo loguea y se reintenta en el siguiente llamado.
 * - Ya se llama desde el jwtValidator para todo request autenticado de un usuario de la app
 *   (no del panel). Otros módulos (p. ej. rachas de gamificación, `POST /users/me/activity`)
 *   pueden reutilizarlo: `await recordDailyActivity(userId)`.
 */
const recorder = createDailyActivityRecorder({ write: insertDailyActivity });

export const recordDailyActivity = (userId: number | string): Promise<void> =>
  recorder.record(userId);

export default recordDailyActivity;
