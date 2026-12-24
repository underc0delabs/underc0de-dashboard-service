import { claudeConfigurado } from "../../core/config.js";
import { AGENTES, REC_ESTADOS, REC_TRANSICIONES } from "../../core/estados.js";
import { hoy } from "../../core/fechas.js";
import { trabajoEncolar } from "../agentes/trabajos.js";
import { auditar } from "../auditoria.js";
import { recListar, recTransicion } from "../datos.js";
import { dbRows } from "../db.js";
import { fallo, idObligatorio, promptRecomendacion, REC_ETIQUETAS, validarRecEstado } from "./flujos.js";
import { paginaDe, unoDe, type IntelSeccion, type ResultadoAccion, type SeccionCtx } from "./tipos.js";

/**
 * Sección "Recomendaciones" (antes intel/vistas/recomendaciones.php) y "SEO y GEO" (seo.php, la misma
 * vista filtrada a seo-analyst, geo-analyst y post-optimizer). Ciclo de vida:
 * NEW → REVIEWED → APPROVED → IN_PROGRESS → IMPLEMENTED → MEASURED (o REJECTED con motivo).
 *
 * GET  s/<sec>?estado=&pag=          → { filas (filas tal cual, para exportar), total, pagina, paginas, conteo,
 *                                        transiciones, etiquetas, agentes, cambiosPorRec, prompts, claudeListo, hoy }
 * POST s/<sec>/rec_estado            { id, nuevo, motivo_rechazo?, metrica_inicial?, fecha_implementacion?, objetivo?,
 *                                      ventana_medicion?, resultado?, variacion?, confianza_resultado?, factores_externos? }
 * POST s/<sec>/preparar_cambios      { id }  encola "preparar-cambios" para una recomendación APROBADA → { trabajo }
 * POST s/<sec>/rec_aprobar_todo      {}      aprueba NEW/REVIEWED de la sección y encola hasta 10 preparaciones
 */

export const POR_PAGINA = 30;
export const MAX_PREPARAR = 10;

export const dep = { recListar, recTransicion, trabajoEncolar, auditar, claudeConfigurado };

const filtroSql = (agentes: readonly string[] | null) => (agentes ? " AND agente IN (:agentes)" : "");

/** Aprueba las pendientes y encola hasta MAX_PREPARAR preparaciones (las de responsable "staff" no). */
export const aprobarPendientes = async (
  seccionRec: string,
  pendientes: Array<{ id: number; responsable: string | null }>,
  ctx: SeccionCtx,
): Promise<ResultadoAccion> => {
  let aprobadas = 0;
  let preparando = 0;
  let errEncolar: string | null = null;
  const conClaude = dep.claudeConfigurado();
  for (const f of pendientes) {
    if ((await dep.recTransicion(Number(f.id), "APPROVED")) !== null) continue;
    aprobadas++;
    if (f.responsable !== "staff" && conClaude) {
      if (preparando >= MAX_PREPARAR) continue;
      const r = await dep.trabajoEncolar("preparar-cambios", String(f.id), "manual", ctx.actor.usuario);
      if (r.error) errEncolar ??= r.error;
      else preparando++;
    }
  }
  await dep.auditar(ctx.actor, "recomendaciones_aprobar_todo", `${seccionRec}: ${aprobadas} aprobadas, ${preparando} a preparar`);
  return {
    tipo: "ok",
    mensaje: `Aprobadas: ${aprobadas}. El ejecutor está preparando los cambios de ${preparando} (las que no pueda resolver quedan como tareas para el staff). Revisalos en el Plan del mes.${errEncolar ? ` Aviso: ${errEncolar}` : ""}`,
    aprobadas,
    preparando,
    ir: "plan",
  };
};


export const crearSeccionRec = (seccionRec: "recomendaciones" | "seo", agentesFiltro: readonly string[] | null): IntelSeccion => {
  const rep = agentesFiltro ? { agentes: [...agentesFiltro] } : {};

  const cargar = async (ctx: SeccionCtx) => {
    const estado = unoDe(ctx.query.estado, ["", ...REC_ESTADOS] as const, "");
    const pagina = paginaDe(ctx.query.pag);
    const res = await dep.recListar(
      { ...(estado ? { estado } : {}), ...(agentesFiltro ? { agentes: [...agentesFiltro] } : {}) },
      POR_PAGINA,
      (pagina - 1) * POR_PAGINA,
    );
    const conteo: Record<string, number> = {};
    for (const f of await dbRows<{ estado: string; c: string }>(
      `SELECT estado, COUNT(*) AS c FROM intel_recomendaciones WHERE 1 = 1${filtroSql(agentesFiltro)} GROUP BY estado`,
      rep,
    )) {
      conteo[f.estado] = Number(f.c);
    }
    // Última propuesta de cambios (no BORRADOR) de cada recomendación listada.
    const ids = res.filas.map((r) => Number(r.id));
    const cambiosPorRec: Record<string, { id: number; estado: string }> = {};
    if (ids.length) {
      for (const f of await dbRows(
        `SELECT recomendacion_id, id, estado FROM intel_cambios WHERE estado <> 'BORRADOR' AND recomendacion_id IN (:ids) ORDER BY id`,
        { ids },
      )) {
        cambiosPorRec[String(f.recomendacion_id)] = { id: Number(f.id), estado: f.estado };
      }
    }
    const prompts: Record<string, string> = {};
    for (const r of res.filas) prompts[String(r.id)] = promptRecomendacion(r);
    return {
      seccion: seccionRec,
      agentesFiltro,
      estado,
      filas: res.filas,
      total: res.total,
      pagina,
      porPagina: POR_PAGINA,
      paginas: Math.ceil(res.total / POR_PAGINA),
      conteo,
      pendientes: (conteo.NEW ?? 0) + (conteo.REVIEWED ?? 0),
      transiciones: REC_TRANSICIONES,
      etiquetas: REC_ETIQUETAS,
      agentes: AGENTES,
      cambiosPorRec,
      prompts,
      claudeListo: dep.claudeConfigurado(),
      hoy: hoy(),
    };
  };

  const recEstado = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
    const { id, nuevo, extra } = validarRecEstado(ctx.body);
    const err = await dep.recTransicion(id, nuevo, extra);
    if (err) throw fallo(err);
    await dep.auditar(ctx.actor, "recomendacion_estado", `#${id} → ${nuevo}`);
    return { tipo: "ok", mensaje: `Recomendación actualizada: ${REC_ETIQUETAS[nuevo]}.` };
  };

  const prepararCambios = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
    const id = idObligatorio(ctx.body.id, "Falta la recomendación.");
    const r = await dep.trabajoEncolar("preparar-cambios", String(id), "manual", ctx.actor.usuario);
    if (r.error || !r.id) throw fallo(r.error || "No se pudo encolar la tarea.");
    await dep.auditar(ctx.actor, "agentes_encolar", `preparar-cambios rec #${id} #${r.id}`);
    return {
      tipo: "ok",
      mensaje: "El implementador está preparando los cambios. Cuando termine, la propuesta aparece en Cambios para que la apruebes.",
      trabajo: r.id,
    };
  };

  /* Aprobar todo lo pendiente de esta sección y pedirle al ejecutor que prepare los cambios de las que
     puede resolver (aparecen en el Plan del mes; nada se publica sin el clic de "Aplicar"). */
  const aprobarTodo = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
    const pendientes = await dbRows<{ id: number; responsable: string | null }>(
      `SELECT id, responsable FROM intel_recomendaciones WHERE estado IN ('NEW', 'REVIEWED')${filtroSql(agentesFiltro)}
        ORDER BY prioridad DESC, id`,
      rep,
    );
    return aprobarPendientes(seccionRec, pendientes, ctx);
  };

  return {
    cargar,
    acciones: {
      rec_estado: recEstado,
      preparar_cambios: prepararCambios,
      rec_aprobar_todo: aprobarTodo,
    },
  };
};

export const seccion: IntelSeccion = crearSeccionRec("recomendaciones", null);
