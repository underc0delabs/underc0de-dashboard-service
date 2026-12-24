import { foroMcpConfigurado } from "../../core/config.js";
import { diffLineas } from "../../core/diff.js";
import { cambio, cambioAplicar, cambioAprobar, cambioRechazar, cambioRevertir } from "../cambios.js";
import { dbOne, dbRows } from "../db.js";
import { COMO_SE_APLICA_CAMBIO, confirmado, fallo, huellaDe, idObligatorio, promptFallo } from "./flujos.js";
import { idDe, textoDe, type IntelSeccion, type ResultadoAccion, type SeccionCtx } from "./tipos.js";

/**
 * Sección "Cambios en el foro" (antes intel/vistas/cambios.php): propuestas del agente implementador.
 * El admin compara antes/después, aprueba la versión exacta (huella), la aplica (lo hace la API por
 * el MCP del foro) y puede deshacerla. Los textos se devuelven crudos: el panel los escapa; las
 * diferencias por línea vienen calculadas (diff: [signo, línea][]).
 *
 * GET  s/cambios[?id=]             → { cambio, rec, sinKey, puedeRevertir, prompt } o { lista, sinKey }
 * POST s/cambios/cambio_aprobar    { id, huella, confirmo }   aprueba la versión exacta que vio el admin
 * POST s/cambios/cambio_rechazar   { id, motivo }
 * POST s/cambios/cambio_aplicar    { id, confirmo_aplicar }   aplica en el foro (irreversible salvo "deshacer")
 * POST s/cambios/cambio_revertir   { id, confirmo_revertir }  vuelve al texto anterior
 * (la auditoría de cada una la hacen las funciones de cambios.ts)
 */

export const CAMBIO_TIPOS_ETIQUETA: Record<string, string> = {
  editar_tema: "Editar tema",
  descripcion_foro: "Descripción del foro",
  fijar_tema: "Fijar / desfijar tema",
};

/** acciones (TEXT con JSON o ya decodificadas) → lista. */
export const parseAcciones = (v: unknown): any[] => {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string" || v === "") return [];
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};

const txt = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** Agrega a cada acción las diferencias por línea de lo que cambia (título, cuerpo o descripción). */
export const accionesConDiff = (acciones: any[], diff = diffLineas) =>
  acciones.map((a) => {
    const antes = a?.antes ?? {};
    const despues = a?.despues ?? {};
    const d: Record<string, Array<[string, string]>> = {};
    if (a?.tipo === "editar_tema") {
      if (txt(antes.titulo) !== txt(despues.titulo)) d.titulo = diff(txt(antes.titulo), txt(despues.titulo));
      if (txt(antes.cuerpo) !== txt(despues.cuerpo)) d.cuerpo = diff(txt(antes.cuerpo), txt(despues.cuerpo));
    } else if (a?.tipo === "descripcion_foro") {
      d.descripcion = diff(txt(antes.descripcion), txt(despues.descripcion));
    }
    return { ...a, diff: d };
  });

export const dep = { cambio, cambioAprobar, cambioRechazar, cambioAplicar, cambioRevertir };

const OK: Record<string, string> = {
  cambio_aprobar: 'Propuesta aprobada. Todavía no se aplicó: usá "Aplicar en el foro".',
  cambio_rechazar: "Propuesta rechazada.",
  cambio_aplicar: "Cambios aplicados en el foro. La recomendación quedó como implementada.",
  cambio_revertir: "Cambios deshechos: el foro volvió al estado anterior.",
};

const ejecutar = async (nombre: string, ctx: SeccionCtx): Promise<string | null> => {
  const id = idObligatorio(ctx.body.id, "Falta el cambio.");
  const admin = ctx.actor.usuario;
  const b = ctx.body;
  switch (nombre) {
    case "cambio_aprobar":
      return !confirmado(b.confirmo) ? "Marcá que revisaste todas las acciones." : dep.cambioAprobar(id, huellaDe(b.huella), admin, ctx.actor);
    case "cambio_rechazar":
      return dep.cambioRechazar(id, textoDe(b.motivo, 500), admin, ctx.actor);
    case "cambio_aplicar":
      return !confirmado(b.confirmo_aplicar) ? "Confirmá que querés aplicar los cambios en el foro." : dep.cambioAplicar(id, admin, ctx.actor);
    case "cambio_revertir":
      return !confirmado(b.confirmo_revertir) ? "Confirmá que querés deshacer los cambios." : dep.cambioRevertir(id, admin, ctx.actor);
  }
  return null;
};

const accion =
  (nombre: string) =>
  async (ctx: SeccionCtx): Promise<ResultadoAccion> => {
    const err = await ejecutar(nombre, ctx);
    if (err) throw fallo(err);
    return { tipo: "ok", mensaje: OK[nombre] };
  };

const cargar = async (ctx: SeccionCtx) => {
  const sinKey = !foroMcpConfigurado();
  const id = idDe(ctx.query.id);
  const c = id ? await dep.cambio(id) : null;
  if (c) {
    const acciones = parseAcciones(c.acciones);
    const rec = await dbOne(`SELECT id, titulo, estado, agente FROM intel_recomendaciones WHERE id = :id`, { id: c.recomendacion_id });
    return {
      cambio: { ...c, acciones: accionesConDiff(acciones) },
      rec,
      sinKey,
      puedeRevertir: ["APLICADO", "FALLIDO"].includes(c.estado) && acciones.some((a) => !!a?.aplicada),
      prompt: c.error
        ? promptFallo(`Aplicar o deshacer un cambio del agente en el foro (cambio #${Number(c.id)})`, String(c.error), [
            ["Recomendación", rec?.titulo ?? ""],
            [
              "Acciones",
              acciones
                .map((a) => `- ${a.tipo} sobre ${a.etiqueta} (id ${a.objetivo})${a.aplicada ? " — aplicada" : ""}`)
                .join("\n"),
            ],
            ["Cómo se aplica", COMO_SE_APLICA_CAMBIO],
          ])
        : null,
    };
  }
  const lista = (
    await dbRows(
      `SELECT c.id, c.recomendacion_id, c.estado, c.resumen, c.creado_en, c.aplicado_en, c.acciones, r.titulo
         FROM intel_cambios c LEFT JOIN intel_recomendaciones r ON r.id = c.recomendacion_id
        WHERE c.estado <> 'BORRADOR' ORDER BY c.id DESC LIMIT 60`,
    )
  ).map(({ acciones, ...f }) => ({ ...f, tipos: parseAcciones(acciones).map((a) => String(a?.tipo ?? "")) }));
  return { cambio: null, lista, sinKey };
};

export const seccion: IntelSeccion = {
  cargar,
  acciones: {
    cambio_aprobar: accion("cambio_aprobar"),
    cambio_rechazar: accion("cambio_rechazar"),
    cambio_aplicar: accion("cambio_aplicar"),
    cambio_revertir: accion("cambio_revertir"),
  },
};
