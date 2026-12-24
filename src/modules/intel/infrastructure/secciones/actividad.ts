import { parseRango } from "../../core/fechas.js";
import { estadoFuente, mesesDe, quiereExportar, tablaActividadDe } from "../../core/vistas.js";
import { puente } from "../puente.js";
import type { IntelSeccion } from "./tipos.js";

/**
 * Sección "actividad" (antes intel/vistas/actividad.php): serie diaria del rango elegido y
 * evolución mensual (?meses=12|24|36). ?export=1&tabla=dia|mes → la serie elegida.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const rango = parseRango(query);
    const meses = mesesDe(query.meses);

    const dia = await puente("actividad_dia", { desde: rango.desde, hasta: rango.hasta });
    // Si el puente no está configurado no tiene sentido pedir la serie mensual.
    const mes = dia.ok || dia.error !== "no_configurado" ? await puente("actividad_mes", { hasta: rango.hasta, meses }) : dia;

    if (quiereExportar(query)) {
      const tabla = tablaActividadDe(query.tabla);
      const r = tabla === "mes" ? mes : dia;
      return {
        rango,
        exportar: r.ok && Array.isArray(r.datos?.serie) ? { nombre: `intel_actividad_${tabla}`, filas: r.datos.serie, meta: r.datos.meta ?? {} } : null,
      };
    }

    return {
      rango,
      meses,
      dia: { res: estadoFuente(dia), serie: dia.ok && Array.isArray(dia.datos?.serie) ? dia.datos.serie : [] },
      mes: { res: estadoFuente(mes), serie: mes.ok && Array.isArray(mes.datos?.serie) ? mes.datos.serie : [] },
    };
  },
};
