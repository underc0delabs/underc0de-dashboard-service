import { claudeConfigurado, intelConfig } from "../../core/config.js";
import { AGENTES, TAREAS_AGENTES } from "../../core/estados.js";
import { mbSub } from "../../core/validar.js";
import {
  agentesGastoMes,
  ESTADOS_ACTIVOS,
  MSG_CANCELACION_PEDIDA,
  MSG_ENCOLADO,
  trabajoCancelar,
  trabajoEncolar,
  trabajoObtener,
  trabajosListar,
} from "../agentes/trabajos.js";
import { auditar } from "../auditoria.js";
import { dbRows, dbValue } from "../db.js";
import { argumentoTarea, fallo, idObligatorio, promptFallo, ultimasLineas } from "./flujos.js";
import { idDe, rechazo, type IntelSeccion, type ResultadoAccion, type SeccionCtx } from "./tipos.js";

/**
 * Sección "Agentes" (antes intel/vistas/agentes.php): ejecución manual desde el panel (cola de trabajos
 * que corre el proceso src/jobs/intelWorker.ts con la API de Claude), los agentes especializados,
 * sus ejecuciones, errores y resultados.
 *
 * GET  s/agentes[?trabajo=]          → { tareas, configurado, gastoMes, topeMes, topeEjecucion, modelo, trabajos, enCola,
 *                                        hayActivos, trabajo (detalle con resultado y registro), agentes, ejecuciones, tokensActivos }
 * POST s/agentes/agente_ejecutar     { tarea, argumento? } → { trabajo }
 * POST s/agentes/agente_cancelar     { id }                → { trabajo }  (PENDIENTE: se cancela ya; EN_CURSO: al terminar el paso)
 */

export const dep = { trabajoEncolar, trabajoCancelar, auditar, trabajosListar, trabajoObtener, agentesGastoMes, claudeConfigurado };

const ejecutar = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const tarea = typeof ctx.body.tarea === "string" ? ctx.body.tarea : "";
  if (!Object.prototype.hasOwnProperty.call(TAREAS_AGENTES, tarea)) throw rechazo("Tarea desconocida.");
  const arg = argumentoTarea(ctx.body.argumento);
  const r = await dep.trabajoEncolar(tarea, arg, "manual", ctx.actor.usuario);
  if (r.error || !r.id) throw fallo(r.error || "No se pudo encolar la tarea.");
  await dep.auditar(ctx.actor, "agentes_encolar", `${tarea}${arg !== "" ? ` (${mbSub(arg, 0, 40)})` : ""} #${r.id}`);
  return { tipo: "ok", mensaje: MSG_ENCOLADO, trabajo: r.id };
};

const cancelar = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const id = idObligatorio(ctx.body.id, "Falta el trabajo.");
  const err = await dep.trabajoCancelar(id, ctx.actor); // audita 'agentes_cancelar'
  if (err) throw fallo(err);
  return { tipo: "ok", mensaje: MSG_CANCELACION_PEDIDA, trabajo: id };
};

const promptTrabajo = (t: any): string | null =>
  t?.error
    ? promptFallo(`Ejecución de agentes desde el panel (trabajo #${Number(t.id)}, tarea ${t.tarea})`, String(t.error), [
        ["Último paso", String(t.progreso ?? "")],
        ["Registro (últimas líneas)", ultimasLineas(t.registro, 15)],
        [
          "Cómo funciona",
          "Un proceso aparte de la API (src/jobs/intelWorker.ts, con pm2) toma la cola intel_agente_trabajos y llama a la API de Claude (src/modules/intel/infrastructure/agentes/claude.ts) con las herramientas del MCP del panel. Corre en el VPS con Node 16 y PostgreSQL.",
        ],
      ])
    : null;

const cargar = async (ctx: SeccionCtx) => {
  const trabajos = await dep.trabajosListar(30);
  const activos = trabajos.filter((t: any) => (ESTADOS_ACTIVOS as readonly string[]).includes(t.estado));
  const idTrabajo = idDe(ctx.query.trabajo);
  const trabajo = idTrabajo ? await dep.trabajoObtener(idTrabajo) : null;

  const ultimas: Record<string, { ultima: string; ok: number; err: number; total: number }> = {};
  for (const f of await dbRows(
    `SELECT agente, MAX(inicio) AS ultima, SUM(CASE WHEN estado = 'ok' THEN 1 ELSE 0 END) AS ok,
            SUM(CASE WHEN estado = 'error' THEN 1 ELSE 0 END) AS err, COUNT(*) AS total
       FROM intel_ejecuciones GROUP BY agente`,
  )) {
    ultimas[f.agente] = { ultima: f.ultima, ok: Number(f.ok), err: Number(f.err), total: Number(f.total) };
  }
  const recs: Record<string, number> = {};
  for (const f of await dbRows(`SELECT agente, COUNT(*) AS c FROM intel_recomendaciones GROUP BY agente`)) recs[f.agente] = Number(f.c);
  const ejecuciones = (await dbRows(`SELECT * FROM intel_ejecuciones ORDER BY id DESC LIMIT 60`)).map((x) => ({
    ...x,
    prompt:
      x.estado === "error" && x.error
        ? promptFallo(`Ejecución del agente ${x.agente} (#${Number(x.id)}, tarea ${x.tarea || "—"})`, String(x.error), [
            ["Inicio", x.inicio instanceof Date ? x.inicio.toISOString() : String(x.inicio ?? "")],
            ["Resumen del agente", String(x.resumen ?? "")],
          ])
        : null,
  }));
  const tokensActivos = Number(await dbValue(`SELECT COUNT(*) AS c FROM intel_mcp_tokens WHERE revocado_en IS NULL`));

  return {
    tareas: TAREAS_AGENTES,
    configurado: dep.claudeConfigurado(),
    modelo: intelConfig.claudeModelo(),
    gastoMes: await dep.agentesGastoMes(),
    topeMes: intelConfig.agentesMensualUsd(),
    topeEjecucion: intelConfig.agentesTopeUsd(),
    trabajos,
    hayActivos: activos.length > 0,
    enCola: [...new Set(activos.map((t: any) => t.tarea))],
    trabajo: trabajo ? { ...trabajo, prompt: promptTrabajo(trabajo) } : null,
    agentes: Object.entries(AGENTES).map(([clave, a]) => ({
      clave,
      ...a,
      ultima: ultimas[clave] ?? null,
      recomendaciones: recs[clave] ?? 0,
    })),
    ejecuciones,
    tokensActivos,
  };
};

export const seccion: IntelSeccion = {
  cargar,
  acciones: { agente_ejecutar: ejecutar, agente_cancelar: cancelar },
};
