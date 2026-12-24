import { BORRADOR_EDITABLE, BORRADOR_ESTADOS, BORRADOR_TRANSICIONES, ESQ_BORRADOR_EDICION, type BorradorEstado } from "../../core/estados.js";
import { mbSub, validar } from "../../core/validar.js";
import { auditar } from "../auditoria.js";
import { borrador, borradorEditar, borradorTransicion } from "../datos.js";
import { dbRows } from "../db.js";
import { puente } from "../puente.js";
import { publicarBorrador } from "../publicar.js";
import { BORRADOR_ETIQUETAS, confirmado, datosGuardarBorrador, decidirEstadoBorrador, fallo, idObligatorio, promptFallo } from "./flujos.js";
import { idDe, noExiste, rechazo, unoDe, type IntelSeccion, type ResultadoAccion, type SeccionCtx } from "./tipos.js";

/**
 * Sección "Estudio de contenido IA" (antes intel/vistas/estudio.php): borradores por estado y ficha de
 * cada uno (edición, vista previa BBCode —la dibuja el panel con el renderizador seguro—, revisión del
 * agente, aprobación humana de una versión exacta, publicación controlada en el foro e historial).
 *
 * GET  s/estudio[?estado=]           → { lista, conteo, foros, etiquetas }
 * GET  s/estudio?id=                 → { borrador, editable, siguientes, historial, foros, etiquetas, prompt }
 * POST s/estudio/guardar  { id, titulo?, contenido?, fuentes?, board_id? }       nueva versión
 * POST s/estudio/estado   { id, nuevo, detalle?, version?, confirmo? }          transición humana (APPROVED fija la versión)
 * POST s/estudio/publicar { id, confirmo_publicar }                             publica en el foro (create_topic)
 */

export const dep = {
  borrador,
  borradorEditar,
  borradorTransicion,
  publicarBorrador,
  auditar,
};

const ORDEN_ESTUDIO = `CASE estado WHEN 'READY_FOR_APPROVAL' THEN 1 WHEN 'APPROVED' THEN 2 WHEN 'FAILED' THEN 3 WHEN 'REVIEW' THEN 4
  WHEN 'DRAFT' THEN 5 WHEN 'RESEARCHING' THEN 6 WHEN 'IDEA' THEN 7 WHEN 'PUBLISHING' THEN 8 WHEN 'PUBLISHED' THEN 9
  WHEN 'REJECTED' THEN 10 WHEN 'CANCELLED' THEN 11 ELSE 12 END`;

/** Estados a los que un admin puede llevar el borrador desde el panel (sin los de 'sistema'). */
export const siguientesAdmin = (estado: string): string[] =>
  Object.entries(BORRADOR_TRANSICIONES[estado as BorradorEstado] ?? {})
    .filter(([, quien]) => quien !== "sistema")
    .map(([e]) => e);

/** Borrador del body o 404 (igual que el PHP: "El borrador no existe."). */
const borradorDe = async (ctx: SeccionCtx) => {
  const id = idObligatorio(ctx.body.id, "Falta el borrador.");
  const b = await dep.borrador(id);
  if (!b) throw noExiste("El borrador no existe.");
  return { id, b };
};

const guardar = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const { id } = await borradorDe(ctx);
  const [limpios, errores] = validar(datosGuardarBorrador(id, ctx.body), ESQ_BORRADOR_EDICION);
  if (errores.length) throw rechazo(errores.join(" "));
  const err = await dep.borradorEditar(limpios, ctx.actor.usuario);
  if (err) throw fallo(err);
  await dep.auditar(ctx.actor, "borrador_editar", `#${id}`);
  return { tipo: "ok", mensaje: "Cambios guardados (nueva versión)." };
};

const estado = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const { id, b } = await borradorDe(ctx);
  const yo = ctx.actor.usuario;
  const d = decidirEstadoBorrador(b, ctx.body, yo);
  const err = await dep.borradorTransicion(id, d.nuevo, "admin", yo, d.detalle, d.extra);
  if (err) throw fallo(err);
  await dep.auditar(ctx.actor, "borrador_estado", `#${id} → ${d.nuevo}${d.detalle ? ` (${mbSub(d.detalle, 0, 100)})` : ""}`);
  return { tipo: "ok", mensaje: `Estado actualizado: ${BORRADOR_ETIQUETAS[d.nuevo]}.` };
};

const publicar = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const { id } = await borradorDe(ctx);
  if (!confirmado(ctx.body.confirmo_publicar)) throw rechazo("Confirmá la publicación.");
  const err = await dep.publicarBorrador(id, ctx.actor.usuario, ctx.actor);
  if (err) throw fallo(err);
  return { tipo: "ok", mensaje: "Publicado en el foro." };
};

/** Foros públicos del puente: [{ id, nombre: "Categoría › Foro" }] (vacío si no hay conexión). */
const forosDelPuente = async () => {
  const r = await puente("foros", {});
  const foros: Array<{ id: number; nombre: string }> = [];
  if (r.ok && Array.isArray(r.datos?.foros)) {
    for (const f of r.datos.foros) foros.push({ id: Number(f.id_board), nombre: `${f.categoria} › ${f.nombre}` });
  }
  return { foros, forosError: r.ok ? null : r.error };
};

const cargar = async (ctx: SeccionCtx) => {
  const { foros, forosError } = await forosDelPuente();
  const id = idDe(ctx.query.id);
  if (id) {
    const b = await dep.borrador(id);
    if (!b) throw noExiste("El borrador no existe.");
    const historial = await dbRows(`SELECT * FROM intel_borrador_historial WHERE borrador_id = :id ORDER BY id DESC`, { id });
    return {
      borrador: { ...b, clave_publicacion: undefined },
      editable: (BORRADOR_EDITABLE as readonly string[]).includes(b.estado),
      siguientes: siguientesAdmin(b.estado),
      historial,
      foros,
      forosError,
      etiquetas: BORRADOR_ETIQUETAS,
      prompt: b.error
        ? promptFallo(`Publicar un artículo del Estudio de contenido en el foro (borrador #${Number(b.id)})`, String(b.error), [
            ["Artículo", `${b.titulo} (foro ${b.board_id || "sin elegir"})`],
            [
              "Cómo se publica",
              "La API del panel (src/modules/intel/infrastructure/publicar.ts) llama a la herramienta create_topic del MCP del foro (https://underc0de.org/foro/mcp.php) con la key INTEL_FORO_MCP_KEY.",
            ],
          ])
        : null,
    };
  }
  const estadoFiltro = unoDe(ctx.query.estado, ["", ...BORRADOR_ESTADOS] as const, "");
  const lista = await dbRows(
    `SELECT id, titulo, estado, version, board_id, creado_por, aprobado_por, url_publicada, actualizado_en FROM intel_borradores
      ${estadoFiltro ? "WHERE estado = :estado" : ""} ORDER BY ${ORDEN_ESTUDIO}, actualizado_en DESC LIMIT 200`,
    { estado: estadoFiltro },
  );
  const conteo: Record<string, number> = {};
  for (const f of await dbRows<{ estado: string; c: string }>(`SELECT estado, COUNT(*) AS c FROM intel_borradores GROUP BY estado`)) {
    conteo[f.estado] = Number(f.c);
  }
  return { estado: estadoFiltro, lista, conteo, foros, forosError, etiquetas: BORRADOR_ETIQUETAS };
};

export const seccion: IntelSeccion = {
  cargar,
  acciones: { guardar, estado, publicar },
};
