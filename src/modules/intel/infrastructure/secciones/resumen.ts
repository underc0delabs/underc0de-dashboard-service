import { parseRango } from "../../core/fechas.js";
import { estadoFuente, KPIS_RESUMEN, quiereExportar, resumenFilasExport } from "../../core/vistas.js";
import { informeUltimo, recListar } from "../datos.js";
import { puente } from "../puente.js";
import type { IntelSeccion } from "./tipos.js";

/**
 * Sección "resumen" (antes intel/vistas/resumen.php): indicadores del foro en el período elegido,
 * comparados con el período anterior de igual duración, evolución diaria, totales, foros más
 * activos, alertas del último informe diario y recomendaciones nuevas. ?export=1 → filas del resumen.
 * La tarjeta "Ahora mismo" la pide el panel aparte (GET /gestion/intel/vivo).
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const rango = parseRango(query);
    const par = { desde: rango.desde, hasta: rango.hasta };
    const res = await puente("resumen", par);
    const d = res.ok && res.datos && typeof res.datos === "object" ? res.datos : null;

    if (quiereExportar(query)) {
      return { rango, exportar: d ? { nombre: "intel_resumen", filas: resumenFilasExport(d), meta: d.meta ?? {} } : null };
    }

    const dia = d ? await puente("actividad_dia", par) : null;
    const [ultimo, recs] = await Promise.all([informeUltimo("diario"), recListar({ estado: "NEW" }, 5)]);
    const per = d?.periodo ?? {};
    const ant = d?.anterior ?? {};

    return {
      rango,
      res: estadoFuente(res),
      kpis: KPIS_RESUMEN.map(([clave, etiqueta, ayuda]) => ({
        clave,
        etiqueta,
        ayuda,
        periodo: per[clave] ?? null,
        anterior: ant[clave] ?? null,
      })),
      totales: d?.totales ?? null,
      foros_mas_activos: Array.isArray(d?.foros_mas_activos) ? d.foros_mas_activos : [],
      dia: dia ? { res: estadoFuente(dia), serie: dia.ok && Array.isArray(dia.datos?.serie) ? dia.datos.serie : [] } : null,
      ultimo_informe: ultimo
        ? { id: ultimo.id, desde: ultimo.desde, hasta: ultimo.hasta, alertas: Array.isArray(ultimo.alertas) ? ultimo.alertas : [] }
        : null,
      recomendaciones: recs.filas.map((r) => ({ id: r.id, titulo: r.titulo, prioridad: r.prioridad, confianza: r.confianza })),
    };
  },
};
