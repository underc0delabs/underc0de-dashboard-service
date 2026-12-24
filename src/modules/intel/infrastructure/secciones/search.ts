import { intelConfig } from "../../core/config.js";
import { gscRango, parseRango } from "../../core/fechas.js";
import { estadoFuente, GSC_VISTAS, gscFilasVista, quiereExportar, vistaGscDe } from "../../core/vistas.js";
import { gscBajoCtr, gscConfigurado, gscConsulta, gscOportunidades, gscTendencias } from "../google.js";
import type { IntelSeccion } from "./tipos.js";

/** Qué hace falta para conectar Search Console (antes intel_pendiente() de search.php). */
export const PENDIENTE_GSC = {
  titulo: "Conectar Google Search Console",
  fase: 2,
  descripcion:
    "Consultas, páginas, clics, impresiones, CTR y posición media; páginas con bajo CTR, consultas cerca del top 10 y tendencias. Solo lectura.",
  requisitos: [
    'Activá la API "Google Search Console API" en el mismo proyecto de Google Cloud de GA4.',
    'En Search Console → Configuración → Usuarios y permisos: agregá el email de la cuenta de servicio (permiso "Restringido" alcanza).',
    'Cargá la propiedad en INTEL_GSC_SITIO (.env de la API): "sc-domain:underc0de.org" (propiedad de dominio) o la URL exacta con prefijo.',
  ],
};

/**
 * Sección "search" (antes intel/vistas/search.php): consultas, páginas, cerca del top 10, bajo CTR y
 * tendencias (?vista=). Datos finales (terminan 3 días antes de hoy). ?export=1 → todas las filas de la vista.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const rango = parseRango(query);
    if (!gscConfigurado()) {
      return quiereExportar(query) ? { rango, exportar: null } : { rango, configurado: false, pendiente: PENDIENTE_GSC };
    }
    const vista = vistaGscDe(query.vista);
    const gr = gscRango(rango);
    const [cons, pags] = await Promise.all([
      gscConsulta(gr.desde, gr.hasta, ["query"], 1000),
      gscConsulta(gr.desde, gr.hasta, ["page"], 1000),
    ]);
    const consAnt = vista === "tendencias" ? await gscConsulta(gr.ant_desde, gr.ant_hasta, ["query"], 1000) : null;
    const consultas = cons.ok ? cons.datos!.filas : [];

    const filas =
      cons.ok && pags.ok
        ? gscFilasVista(vista, consultas, pags.datos!.filas, consAnt && consAnt.ok ? consAnt.datos!.filas : null, {
            oportunidades: gscOportunidades,
            bajoCtr: gscBajoCtr,
            tendencias: gscTendencias,
          })
        : [];

    if (quiereExportar(query)) {
      return { rango, exportar: cons.ok && pags.ok ? { nombre: `intel_gsc_${vista}`, filas, meta: cons.datos!.meta } : null };
    }

    return {
      rango,
      configurado: true,
      vista,
      vistas: GSC_VISTAS,
      gr,
      sitio: intelConfig.gscSitio(),
      res: estadoFuente(cons),
      tot_clics: cons.ok ? consultas.reduce((a, f) => a + (Number(f.clics) || 0), 0) : null,
      tot_impresiones: cons.ok ? consultas.reduce((a, f) => a + (Number(f.impresiones) || 0), 0) : null,
      n_consultas: consultas.length,
      n_oportunidades: cons.ok ? gscOportunidades(consultas).length : 0,
      filas: filas.slice(0, vista === "tendencias" ? 40 : 100),
    };
  },
};
