import { parseRango } from "../../core/fechas.js";
import { estadoFuente, franjasHorarios, ga4MatrizSesiones, horariosFilasExport, quiereExportar, type MatrizHoraria } from "../../core/vistas.js";
import { ga4Configurado, ga4PorHora } from "../google.js";
import { puente } from "../puente.js";
import type { IntelSeccion } from "./tipos.js";

const esMatriz = (m: unknown): m is number[][] =>
  Array.isArray(m) && m.length === 7 && m.every((f) => Array.isArray(f) && f.length === 24);

/**
 * Sección "horarios" (antes intel/vistas/horarios.php): mapa de calor día × hora de temas nuevos y
 * respuestas, franjas con más participación (temas × 2 + respuestas) y, con GA4, sesiones por día y hora.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const rango = parseRango(query);
    const res = await puente("actividad_hora", { desde: rango.desde, hasta: rango.hasta });
    const x = res.ok ? res.datos : null;
    const d: MatrizHoraria | null =
      x && Array.isArray(x.dias) && x.dias.length === 7 && esMatriz(x.temas) && esMatriz(x.respuestas)
        ? { dias: x.dias.map(String), temas: x.temas, respuestas: x.respuestas }
        : null;

    if (quiereExportar(query)) {
      return { rango, exportar: d ? { nombre: "intel_horarios", filas: horariosFilasExport(d), meta: x.meta ?? {} } : null };
    }

    const estado = estadoFuente(res);
    if (res.ok && !d) Object.assign(estado, { ok: false, error: "error_interno", texto: "El puente devolvió datos con un formato inesperado." });

    let ga4: Record<string, unknown> | null = null;
    if (d) {
      if (!ga4Configurado()) ga4 = { configurado: false };
      else {
        const g = await ga4PorHora(rango.desde, rango.hasta);
        ga4 = {
          configurado: true,
          res: estadoFuente(g),
          matriz: g.ok ? ga4MatrizSesiones(g.datos!.filas) : null,
          zona: g.ok ? String(g.datos!.meta.zona_horaria ?? "?") : null,
        };
      }
    }

    return {
      rango,
      res: estado,
      zona: d ? String(x.meta?.zona_horaria ?? "") : null,
      dias: d?.dias ?? [],
      temas: d?.temas ?? [],
      respuestas: d?.respuestas ?? [],
      franjas: d ? franjasHorarios(d, 6) : [],
      ga4,
    };
  },
};
