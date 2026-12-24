import { OP_ESTADOS } from "../../core/estados.js";
import { mbSub } from "../../core/validar.js";
import { auditar } from "../auditoria.js";
import { borradorHistorial } from "../datos.js";
import { dbExec, dbInsertId, dbOne, dbRows, dbTransaction } from "../db.js";
import { idObligatorio, promptOportunidad } from "./flujos.js";
import { rechazo, unoDe, type IntelSeccion, type ResultadoAccion, type SeccionCtx } from "./tipos.js";

/**
 * Sección "Oportunidades de contenido" (antes intel/vistas/oportunidades.php): temas investigados
 * por los agentes. Desde acá se pide la redacción (crea un borrador en estado IDEA que el agente
 * redactor completa) o se descarta la oportunidad.
 *
 * GET  s/oportunidades?estado=nueva|en_borrador|descartada → { estado, filas (≤100, para exportar), conteo, prompts }
 * POST s/oportunidades/op_borrador  { id }  → { borrador }   solo oportunidades 'nueva'
 * POST s/oportunidades/op_descartar { id }                    solo oportunidades 'nueva'
 */

const YA_PROCESADA = "La oportunidad no existe o ya fue procesada.";

/** Funciones de datos (reemplazables en los tests). */
export const dep = {
  auditar,
  oportunidad: (id: number) => dbOne(`SELECT * FROM intel_oportunidades WHERE id = :id`, { id }),
  descartar: async (id: number): Promise<boolean> =>
    (await dbExec(`UPDATE intel_oportunidades SET estado = 'descartada' WHERE id = :id AND estado = 'nueva'`, { id })) === 1,
  /** Pasa la oportunidad a 'en_borrador' y crea el borrador IDEA (todo o nada). null si ya no estaba 'nueva'. */
  aBorrador: (id: number, titulo: string, usuario: string): Promise<number | null> =>
    dbTransaction(async (t) => {
      const n = await dbExec(`UPDATE intel_oportunidades SET estado = 'en_borrador' WHERE id = :id AND estado = 'nueva'`, { id }, t);
      if (n !== 1) return null;
      const idB = await dbInsertId(
        `INSERT INTO intel_borradores (oportunidad_id, titulo, contenido, estado, creado_por) VALUES (:id, :titulo, '', 'IDEA', :usuario)`,
        { id, titulo: mbSub(titulo, 0, 100), usuario: mbSub(usuario, 0, 50) },
        t,
      );
      await borradorHistorial(idB, usuario, "crear", null, "IDEA", 1, `desde oportunidad #${id}`, t);
      return idB;
    }),
};

const opBorrador = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const id = idObligatorio(ctx.body.id, "Falta la oportunidad.");
  const op = await dep.oportunidad(id);
  if (!op || op.estado !== "nueva") throw rechazo(YA_PROCESADA);
  const idB = await dep.aBorrador(id, String(op.titulo), ctx.actor.usuario);
  if (!idB) throw rechazo(YA_PROCESADA);
  await dep.auditar(ctx.actor, "oportunidad_a_borrador", `#${id} → borrador #${idB}`);
  return { tipo: "ok", mensaje: `Se creó el borrador #${idB} en estado IDEA. El agente redactor lo va a completar.`, borrador: idB };
};

const opDescartar = async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
  const id = idObligatorio(ctx.body.id, "Falta la oportunidad.");
  const op = await dep.oportunidad(id);
  if (!op || op.estado !== "nueva" || !(await dep.descartar(id))) throw rechazo(YA_PROCESADA);
  await dep.auditar(ctx.actor, "oportunidad_descartada", `#${id}`);
  return { tipo: "ok", mensaje: "Oportunidad descartada." };
};

const cargar = async (ctx: SeccionCtx) => {
  const estado = unoDe(ctx.query.estado, OP_ESTADOS, "nueva");
  const filas = await dbRows(`SELECT * FROM intel_oportunidades WHERE estado = :estado ORDER BY prioridad DESC, id DESC LIMIT 100`, { estado });
  const conteo: Record<string, number> = {};
  for (const f of await dbRows<{ estado: string; c: string }>(`SELECT estado, COUNT(*) AS c FROM intel_oportunidades GROUP BY estado`)) {
    conteo[f.estado] = Number(f.c);
  }
  const prompts: Record<string, string> = {};
  for (const o of filas) prompts[String(o.id)] = promptOportunidad(o);
  return { estado, filas, conteo, prompts };
};

export const seccion: IntelSeccion = {
  cargar,
  acciones: { op_borrador: opBorrador, op_descartar: opDescartar },
};
