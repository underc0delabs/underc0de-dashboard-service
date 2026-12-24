import { claudeConfigurado, intelConfig } from "../../core/config.js";
import { TAREAS_AGENTES } from "../../core/estados.js";
import { esFecha } from "../../core/fechas.js";
import { mbLen } from "../../core/validar.js";
import { auditar, type IntelActor } from "../auditoria.js";
import { dbExec, dbOne, dbRows, dbTransaction, dbValue } from "../db.js";

/**
 * Cola de trabajos de agentes (tabla intel_agente_trabajos). Port de intel_trabajo_encolar(),
 * intel_agentes_gasto_mes() (intel/claude.php) y de la acción agente_cancelar (intel/vistas/agentes.php).
 * El panel y el cron solo encolan; los ejecuta el proceso aparte src/jobs/intelWorker.ts.
 */

export const ESTADOS_ACTIVOS = ["PENDIENTE", "EN_CURSO", "CANCELANDO"] as const;

/** Mensajes que muestra el panel después de cada acción (los mismos del PHP). */
export const MSG_ENCOLADO = "Tarea en cola. Empieza en menos de un minuto; esta página se actualiza sola.";
export const MSG_CANCELACION_PEDIDA = "Cancelación pedida: se detiene al terminar el paso actual.";

/** Acceso a la base, inyectable en los tests. */
export type TrabajosDb = {
  estadoRecomendacion(id: number): Promise<string | null>;
  gastoMes(): Promise<number>;
  /** Inserta si no hay otro activo de la misma tarea (y argumento si porArg). Devuelve el id o null si ya hay uno. */
  insertarSiLibre(t: { tarea: string; argumento: string; porArg: boolean; origen: string; usuario: string; modelo: string }): Promise<number | null>;
};

/** Gasto del mes en curso (USD), mes calendario de la zona del módulo. */
export const agentesGastoMes = async (): Promise<number> =>
  Number(
    await dbValue(
      `SELECT COALESCE(SUM(costo_usd), 0) AS total FROM intel_agente_trabajos
        WHERE creado_en >= (date_trunc('month', now() AT TIME ZONE :tz) AT TIME ZONE :tz)`,
      { tz: intelConfig.zonaHoraria() },
    ),
  ) || 0;

export const trabajosDbReal: TrabajosDb = {
  estadoRecomendacion: async (id) =>
    (await dbValue<string>(`SELECT estado FROM intel_recomendaciones WHERE id = :id`, { id })) ?? null,
  gastoMes: agentesGastoMes,
  insertarSiLibre: (t) =>
    dbTransaction(async (tx) => {
      // Serializa el chequeo + alta (dos admins a la vez no encolan la misma tarea dos veces).
      await dbValue(`SELECT pg_advisory_xact_lock(7310, 2) AS ok`, {}, tx);
      const activos = Number(
        await dbValue(
          `SELECT COUNT(*) AS c FROM intel_agente_trabajos
            WHERE tarea = :tarea ${t.porArg ? "AND argumento = :argumento" : ""}
              AND estado IN ('PENDIENTE', 'EN_CURSO', 'CANCELANDO')`,
          { tarea: t.tarea, argumento: t.argumento },
          tx,
        ),
      );
      if (activos > 0) return null;
      const fila = await dbOne<{ id: number }>(
        `INSERT INTO intel_agente_trabajos (tarea, argumento, origen, solicitado_por, modelo)
         VALUES (:tarea, :argumento, :origen, :usuario, :modelo) RETURNING id`,
        { tarea: t.tarea, argumento: t.argumento, origen: t.origen, usuario: t.usuario, modelo: t.modelo },
        tx,
      );
      return Number(fila?.id);
    }),
};

const FOCO_INVALIDO = /[\p{Cc}<>`$]/u;

/**
 * Encola una tarea. Devuelve {id, error: null} o {id: null, error: mensaje}.
 * origen: 'manual' (panel) o 'cron'; usuario: quien la pidió (usuario del admin o 'cron').
 */
export const trabajoEncolar = async (
  tarea: string,
  argumento: string,
  origen: string,
  usuario: string,
  db: TrabajosDb = trabajosDbReal,
): Promise<{ id: number | null; error: string | null }> => {
  const mal = (error: string) => ({ id: null, error });
  if (typeof tarea !== "string" || !Object.prototype.hasOwnProperty.call(TAREAS_AGENTES, tarea)) {
    return mal("Tarea desconocida.");
  }
  if (!claudeConfigurado()) {
    return mal("Falta configurar INTEL_CLAUDE_API_KEY en el .env del backend.");
  }
  let arg = String(argumento ?? "").trim();
  switch (TAREAS_AGENTES[tarea].argumento) {
    case "fecha":
      if (arg !== "" && !esFecha(arg)) return mal("La fecha no es válida.");
      break;
    case "recomendacion": {
      if (!/^\d{1,9}$/.test(arg)) return mal("Falta la recomendación.");
      if ((await db.estadoRecomendacion(Number(arg))) !== "APPROVED") {
        return mal("Solo se preparan cambios para recomendaciones aprobadas.");
      }
      arg = String(Number(arg));
      break;
    }
    case "cantidad":
      if (arg !== "" && !/^[1-5]$/.test(arg)) return mal("La cantidad tiene que ser un número entre 1 y 5.");
      break;
    case "foco":
      if (mbLen(arg) > 40 || FOCO_INVALIDO.test(arg)) {
        return mal("El foco puede tener hasta 40 caracteres, sin símbolos especiales.");
      }
      break;
    default:
      arg = "";
  }
  const tope = intelConfig.agentesMensualUsd();
  if (tope > 0 && (await db.gastoMes()) >= tope) {
    return mal(
      `Se alcanzó el tope mensual de gasto en agentes (US$ ${tope.toFixed(2)}). Se puede subir en INTEL_AGENTES_MENSUAL_USD.`,
    );
  }
  // Una ejecución a la vez por tarea (por recomendación, en "preparar-cambios").
  const porArg = TAREAS_AGENTES[tarea].argumento === "recomendacion";
  const id = await db.insertarSiLibre({
    tarea,
    argumento: arg,
    porArg,
    origen: String(origen).slice(0, 20),
    usuario: String(usuario).slice(0, 100),
    modelo: intelConfig.claudeModelo().slice(0, 60),
  });
  if (id === null) return mal("Esa tarea ya está en cola o ejecutándose.");
  return { id, error: null };
};

/**
 * Pide cancelar un trabajo (igual que 'agente_cancelar'): si está PENDIENTE se cancela ya;
 * si está EN_CURSO pasa a CANCELANDO y el worker lo corta al terminar el paso actual.
 * Siempre audita y responde ok (null), como el PHP; el panel muestra MSG_CANCELACION_PEDIDA.
 */
export const trabajoCancelar = async (id: number, actor: IntelActor): Promise<string | null> => {
  const idT = Number.isInteger(id) && id > 0 ? id : 0;
  await dbExec(
    `UPDATE intel_agente_trabajos SET estado = 'CANCELADO', fin = now(), error = 'Cancelado antes de empezar.'
      WHERE id = :id AND estado = 'PENDIENTE'`,
    { id: idT },
  );
  await dbExec(`UPDATE intel_agente_trabajos SET estado = 'CANCELANDO' WHERE id = :id AND estado = 'EN_CURSO'`, { id: idT });
  await auditar(actor, "agentes_cancelar", `#${idT}`);
  return null;
};

/** Últimos trabajos para el panel (mismas columnas que la vista PHP: sin resultado ni registro). */
export const trabajosListar = (limite = 30) =>
  dbRows(
    `SELECT id, tarea, argumento, estado, origen, solicitado_por, modelo, creado_en, inicio, fin, progreso,
            llamadas_api, costo_usd, error
       FROM intel_agente_trabajos ORDER BY id DESC LIMIT :limite`,
    { limite: Math.max(1, Math.min(500, Math.floor(Number(limite)) || 30)) },
  );

/** Un trabajo completo (con resultado y registro paso a paso). */
export const trabajoObtener = (id: number) =>
  Number.isInteger(id) && id > 0 ? dbOne(`SELECT * FROM intel_agente_trabajos WHERE id = :id`, { id }) : Promise.resolve(null);
