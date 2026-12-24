import { parseRango } from "../../core/fechas.js";
import { erroresAgrupar, erroresPicos, estadoFuente, quiereExportar, tipoErrorDe } from "../../core/vistas.js";
import { puente } from "../puente.js";
import type { IntelSeccion } from "./tipos.js";

/**
 * Sección "errores" (antes intel/vistas/errores.php): log de errores de SMF agrupado, tendencia
 * diaria y picos (media + 2 desvíos). ?tipo=<error_type>; ?export=1 → grupos tal como los da el puente.
 * El pedido para Claude de cada error lo arma el panel (Intel.prompt) con los datos del grupo.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const rango = parseRango(query);
    const tipo = tipoErrorDe(query.tipo);
    const params: Record<string, string | number> = { desde: rango.desde, hasta: rango.hasta, limite: 100 };
    if (tipo !== "") params.tipo = tipo;
    const res = await puente("errores", params);
    const d = res.ok && res.datos && typeof res.datos === "object" ? res.datos : null;
    const grupos = Array.isArray(d?.grupos) ? d.grupos : [];
    const porDia = Array.isArray(d?.por_dia) ? d.por_dia : [];

    if (quiereExportar(query)) {
      return { rango, exportar: d ? { nombre: "intel_errores", filas: grupos, meta: d.meta ?? {} } : null };
    }

    return {
      rango,
      tipo,
      res: estadoFuente(res),
      total: d ? Number(d.meta?.total) || 0 : 0,
      por_tipo: Array.isArray(d?.por_tipo) ? d.por_tipo : [],
      por_dia: porDia,
      picos: erroresPicos(porDia),
      errores: erroresAgrupar(grupos),
    };
  },
};
