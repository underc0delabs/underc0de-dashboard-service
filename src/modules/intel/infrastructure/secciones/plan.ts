import { foroMcpConfigurado, claudeConfigurado } from "../../core/config.js";
import { hoy } from "../../core/fechas.js";
import { mbSub } from "../../core/validar.js";
import { auditar } from "../auditoria.js";
import { cambio, cambioAplicar, cambioAprobarYAplicar, cambioDescartar } from "../cambios.js";
import { recTransicion } from "../datos.js";
import { dbOne, dbRows, dbValue } from "../db.js";
import { accionesConDiff, parseAcciones } from "./cambios.js";
import { COMO_SE_APLICA_CAMBIO, fallo, huellaDe, idObligatorio, promptFallo, promptRecomendacion } from "./flujos.js";
import type { IntelSeccion, ResultadoAccion, SeccionCtx } from "./tipos.js";
import { noExiste } from "./tipos.js";

/**
 * Sección "Plan del mes" (antes intel/vistas/plan.php): lo único que tiene que mirar el admin.
 * Una vez por mes el inspector recorre el sitio, el analista elige las mejoras y el ejecutor deja
 * preparados los cambios en el foro. Acá el admin aplica o descarta cada cambio con un clic (se
 * aplica la versión exacta que está viendo: huella) y marca las tareas del staff como hechas.
 *
 * GET  s/plan                      → { ciclo, listos, tareas, aplicados, sinKey, claudeConfigurado }
 * POST s/plan/plan_aplicar         { id, huella }  aprobar (huella vista) y aplicar; si ya estaba APROBADO, aplicar
 * POST s/plan/plan_descartar       { id }          rechazar la propuesta y su recomendación (no toca el foro)
 * POST s/plan/plan_hecho           { id }          tarea del staff hecha → IMPLEMENTED (se mide en 28 días)
 * POST s/plan/plan_descartar_tarea { id }          tarea → REJECTED
 * "Revisar el sitio ahora" = POST s/agentes/agente_ejecutar { tarea: "informe-mejora" }.
 */

/** Funciones de datos (reemplazables en los tests). */
export const dep = {
  cambio,
  cambioAplicar,
  cambioAprobarYAplicar,
  cambioDescartar,
  recTransicion,
  auditar,
  evidencia: async (id: number): Promise<string> =>
    String((await dbValue<string>(`SELECT evidencia FROM intel_recomendaciones WHERE id = :id`, { id })) ?? ""),
  hoy: () => hoy(),
};

const OK: Record<string, string> = {
  plan_aplicar: 'Listo: el cambio ya está publicado en el foro. Si algo salió mal, se puede deshacer desde "Aplicados".',
  plan_descartar: "Cambio descartado: no se tocó el foro.",
  plan_hecho: "Marcada como hecha. En unas semanas se mide si funcionó.",
  plan_descartar_tarea: "Tarea descartada.",
};

const ejecutar = async (accion: keyof typeof OK, ctx: SeccionCtx): Promise<string | null> => {
  const id = idObligatorio(ctx.body.id);
  const admin = ctx.actor.usuario;
  switch (accion) {
    case "plan_aplicar": {
      const c = await dep.cambio(id);
      if (!c) throw noExiste("El cambio no existe.");
      return c.estado === "APROBADO"
        ? dep.cambioAplicar(id, admin, ctx.actor)
        : dep.cambioAprobarYAplicar(id, huellaDe(ctx.body.huella), admin, ctx.actor);
    }
    case "plan_descartar":
      return dep.cambioDescartar(id, admin, ctx.actor);
    case "plan_hecho": {
      const ev = await dep.evidencia(id);
      // Del estado en que esté (NEW, REVIEWED o APPROVED) se lleva hasta IMPLEMENTED; los pasos que no aplican fallan solos.
      await dep.recTransicion(id, "APPROVED");
      await dep.recTransicion(id, "IN_PROGRESS");
      return dep.recTransicion(id, "IMPLEMENTED", {
        fecha_implementacion: dep.hoy(),
        metrica_inicial: mbSub(ev !== "" ? ev : "Sin dato previo", 0, 200),
        ventana_medicion: "28 días",
      });
    }
    case "plan_descartar_tarea":
      return dep.recTransicion(id, "REJECTED", { motivo_rechazo: "Descartada desde el Plan del mes." });
  }
  return null;
};

const accion =
  (nombre: keyof typeof OK) =>
  async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
    const err = await ejecutar(nombre, ctx);
    if (err) throw fallo(err);
    await dep.auditar(ctx.actor, nombre, `#${Number(ctx.body.id)} por ${ctx.actor.usuario}`);
    return { tipo: "ok", mensaje: OK[nombre] };
  };

const cargar = async () => {
  const ciclo = await dbOne(
    `SELECT id, estado, progreso, creado_en, fin, costo_usd, error FROM intel_agente_trabajos
      WHERE tarea = 'informe-mejora' ORDER BY id DESC LIMIT 1`,
  );
  const listos = (
    await dbRows(
      `SELECT c.*, r.titulo AS rec_titulo, r.problema AS rec_problema, r.evidencia AS rec_evidencia
         FROM intel_cambios c JOIN intel_recomendaciones r ON r.id = c.recomendacion_id
        WHERE c.estado IN ('PROPUESTO', 'APROBADO') ORDER BY r.prioridad DESC, c.id`,
    )
  ).map((c) => ({ ...c, acciones: accionesConDiff(parseAcciones(c.acciones)) }));
  const tareas = (
    await dbRows(
      `SELECT r.* FROM intel_recomendaciones r WHERE r.estado IN ('NEW', 'REVIEWED', 'APPROVED')
          AND NOT EXISTS (SELECT 1 FROM intel_cambios c WHERE c.recomendacion_id = r.id
                           AND c.estado IN ('BORRADOR', 'PROPUESTO', 'APROBADO', 'APLICANDO'))
        ORDER BY r.prioridad DESC, r.id DESC LIMIT 30`,
    )
  ).map((r) => ({ ...r, prompt: promptRecomendacion(r) }));
  const aplicados = (
    await dbRows(
      `SELECT c.id, c.estado, c.aplicado_en, c.revertido_en, c.error, r.titulo
         FROM intel_cambios c JOIN intel_recomendaciones r ON r.id = c.recomendacion_id
        WHERE c.estado IN ('APLICADO', 'FALLIDO', 'REVERTIDO') ORDER BY c.id DESC LIMIT 8`,
    )
  ).map((c) => ({
    ...c,
    prompt:
      c.estado === "FALLIDO"
        ? promptFallo(`Aplicar un cambio del agente en el foro (Plan del mes, cambio #${Number(c.id)})`, String(c.error ?? ""), [
            ["Cambio", c.titulo],
            ["Cómo se aplica", COMO_SE_APLICA_CAMBIO],
          ])
        : null,
  }));
  return {
    ciclo,
    cicloEnCurso: !!ciclo && ["PENDIENTE", "EN_CURSO"].includes(ciclo.estado),
    listos,
    tareas,
    aplicados,
    sinKey: !foroMcpConfigurado(),
    claudeConfigurado: claudeConfigurado(),
  };
};

export const seccion: IntelSeccion = {
  cargar,
  acciones: {
    plan_aplicar: accion("plan_aplicar"),
    plan_descartar: accion("plan_descartar"),
    plan_hecho: accion("plan_hecho"),
    plan_descartar_tarea: accion("plan_descartar_tarea"),
  },
};
