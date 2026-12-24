import { parseRango } from "../../core/fechas.js";
import { estadoFuente, POR_PAGINA, quiereExportar, TEMAS_ORDENES, temasFiltros, temasParams } from "../../core/vistas.js";
import { puente } from "../puente.js";
import type { IntelSeccion } from "./tipos.js";

/**
 * Sección "temas" (antes intel/vistas/temas.php): ranking de temas públicos
 * (?orden=vistas|respuestas|recientes|ultima, ?filtro=creados|todos, ?foro=<id>, ?pag=).
 * ?export=1 → hasta 100 temas desde la página actual.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const rango = parseRango(query);
    const f = temasFiltros(query);
    const exportar = quiereExportar(query);
    const res = await puente("temas_top", temasParams(rango, f, exportar));
    const temas = res.ok && Array.isArray(res.datos?.temas) ? res.datos.temas : [];

    if (exportar) {
      return { rango, exportar: res.ok ? { nombre: "intel_temas", filas: temas, meta: res.datos.meta ?? {} } : null };
    }

    const foros = res.ok ? await puente("foros", { desde: rango.desde, hasta: rango.hasta }) : null;
    const opForos =
      foros?.ok && Array.isArray(foros.datos?.foros)
        ? foros.datos.foros.map((x: any) => ({ id: String(x.id_board), text: `${x.nombre} · ${x.categoria}` }))
        : [];

    return {
      rango,
      ...f,
      por_pagina: POR_PAGINA,
      ordenes: TEMAS_ORDENES,
      res: estadoFuente(res),
      temas,
      total: res.ok ? Number(res.datos?.meta?.total) || 0 : 0,
      foros: opForos,
    };
  },
};
