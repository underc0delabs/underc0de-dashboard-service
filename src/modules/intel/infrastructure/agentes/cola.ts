import { claudeConfigurado } from "../../core/config.js";
import { dbExec, dbOne, dbValue } from "../db.js";
import type { TrabajoFila } from "./claude.js";

/**
 * Procesa la cola de trabajos de agentes: port de intel/agentes_worker.php (una pasada).
 * Lo llama el proceso aparte src/jobs/intelWorker.ts cada minuto, siempre que tenga el bloqueo
 * de instancia única (advisory lock de Postgres): mientras corre una pasada no hay otra, así que
 * cualquier trabajo EN_CURSO/CANCELANDO al empezar es de un proceso que murió.
 */

/** Acceso a la base de la cola, inyectable en los tests. */
export type ColaDb = {
  /** MIN(inicio) de los trabajos EN_CURSO/CANCELANDO (cortados), o null. */
  inicioCortados(): Promise<Date | null>;
  cerrarEjecucionesCortadas(desde: Date): Promise<void>;
  marcarCortados(): Promise<number>;
  cancelarNoEmpezados(): Promise<number>;
  siguientePendiente(): Promise<TrabajoFila | null>;
  /** PENDIENTE → EN_CURSO. true si lo tomó este proceso. */
  tomar(id: number): Promise<boolean>;
  marcarSinClave(id: number): Promise<void>;
};

export const colaDbReal: ColaDb = {
  async inicioCortados() {
    const v = await dbValue(`SELECT MIN(inicio) AS m FROM intel_agente_trabajos WHERE estado IN ('EN_CURSO', 'CANCELANDO')`);
    return v ? new Date(v as string | Date) : null;
  },
  async cerrarEjecucionesCortadas(desde) {
    await dbExec(
      `UPDATE intel_ejecuciones SET estado = 'error', error = 'Interrumpida: el trabajo del panel se cortó.', fin = now()
        WHERE estado = 'en_curso' AND inicio >= :desde`,
      { desde },
    );
  },
  marcarCortados: () =>
    dbExec(
      `UPDATE intel_agente_trabajos SET estado = 'ERROR', fin = now(),
              error = 'El proceso se cortó (reinicio o límite del servidor) durante: ' || COALESCE(NULLIF(progreso, ''), 'inicio') || '. Volvé a ejecutarlo.'
        WHERE estado IN ('EN_CURSO', 'CANCELANDO')`,
    ),
  cancelarNoEmpezados: () =>
    dbExec(
      `UPDATE intel_agente_trabajos SET estado = 'CANCELADO', fin = now(), error = 'Cancelado antes de empezar.'
        WHERE estado = 'CANCELANDO' AND inicio IS NULL`,
    ),
  siguientePendiente: () =>
    dbOne<TrabajoFila>(`SELECT * FROM intel_agente_trabajos WHERE estado = 'PENDIENTE' ORDER BY id LIMIT 1`),
  async tomar(id) {
    return (
      (await dbExec(
        `UPDATE intel_agente_trabajos SET estado = 'EN_CURSO', inicio = now(), progreso = 'iniciando'
          WHERE id = :id AND estado = 'PENDIENTE'`,
        { id },
      )) === 1
    );
  },
  async marcarSinClave(id) {
    await dbExec(
      `UPDATE intel_agente_trabajos SET estado = 'ERROR', fin = now(), error = 'Falta configurar INTEL_CLAUDE_API_KEY.' WHERE id = :id`,
      { id },
    );
  },
};

export type ColaDeps = {
  db: ColaDb;
  ejecutar: (t: TrabajoFila) => Promise<unknown>;
  configurado: () => boolean;
  ahora: () => number;
  /** Duración máxima de una pasada (ms). El PHP usaba ~50 minutos; el minuto siguiente retoma la cola. */
  limiteMs?: number;
  /** Para cortar la pasada antes (apagado del proceso). */
  detener?: () => boolean;
};

/** Una pasada por la cola. Devuelve cuántos trabajos ejecutó y cuántos cortados recuperó. */
export const procesarCola = async (deps: ColaDeps): Promise<{ ejecutados: number; recuperados: number }> => {
  const { db } = deps;
  // Las ejecuciones de agentes que abrió un trabajo cortado también se cierran.
  const cortadoDesde = await db.inicioCortados();
  if (cortadoDesde) await db.cerrarEjecucionesCortadas(cortadoDesde);
  const recuperados = await db.marcarCortados();

  const limite = deps.ahora() + (deps.limiteMs ?? 3000 * 1000);
  let ejecutados = 0;
  while (deps.ahora() < limite && !(deps.detener?.() ?? false)) {
    await db.cancelarNoEmpezados();
    const trabajo = await db.siguientePendiente();
    if (!trabajo) break;
    if (!(await db.tomar(Number(trabajo.id)))) continue;
    if (!deps.configurado()) {
      await db.marcarSinClave(Number(trabajo.id));
      continue;
    }
    await deps.ejecutar(trabajo);
    ejecutados++;
  }
  return { ejecutados, recuperados };
};

export const colaDepsReales = (ejecutar: ColaDeps["ejecutar"], detener?: () => boolean): ColaDeps => ({
  db: colaDbReal,
  ejecutar,
  configurado: claudeConfigurado,
  ahora: () => Date.now(),
  detener,
});
