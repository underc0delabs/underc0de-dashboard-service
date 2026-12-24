import { intelConfig } from "../../core/config.js";
import { parseRango } from "../../core/fechas.js";
import { estadoFuente, ga4SerieDiaria, quiereExportar } from "../../core/vistas.js";
import { ga4Configurado, ga4Diario, ga4Dimension, ga4Paginas, ga4Totales } from "../google.js";
import type { IntelSeccion } from "./tipos.js";

/** Qué hace falta para conectar GA4 (antes intel_pendiente() de analytics.php, con las rutas de la API). */
export const PENDIENTE_GA4 = {
  titulo: "Conectar Google Analytics 4",
  fase: 2,
  descripcion:
    "Sesiones, usuarios y vistas de página por fecha y hora, páginas más vistas, canales, dispositivos, países y engagement desde la API oficial de GA4 (solo lectura).",
  requisitos: [
    'En Google Cloud: creá un proyecto, activá la API "Google Analytics Data API" y creá una cuenta de servicio (sin roles de proyecto).',
    "Descargá la clave JSON de la cuenta de servicio, guardala en el servidor de la API (fuera del repositorio y de las carpetas públicas, permisos 600) y poné su ruta en INTEL_GOOGLE_CREDENCIALES (.env de la API).",
    'En GA4 → Administrar → Acceso a la propiedad: agregá el email de la cuenta de servicio con rol "Lector".',
    "Copiá el ID numérico de la propiedad en INTEL_GA4_PROPIEDAD (.env de la API).",
  ],
};

const filasDe = (r: { ok: boolean; datos: any }) => (r.ok && Array.isArray(r.datos?.filas) ? r.datos.filas : []);

/**
 * Sección "analytics" (antes intel/vistas/analytics.php): totales de GA4 vs. período anterior, tráfico
 * diario, páginas más vistas, canales, dispositivos y países. ?export=1 → páginas más vistas.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const rango = parseRango(query);
    if (!ga4Configurado()) {
      return quiereExportar(query) ? { rango, exportar: null } : { rango, configurado: false, pendiente: PENDIENTE_GA4 };
    }

    if (quiereExportar(query)) {
      const pags = await ga4Paginas(rango.desde, rango.hasta, 25);
      return { rango, exportar: pags.ok ? { nombre: "intel_ga4_paginas", filas: filasDe(pags), meta: pags.datos!.meta } : null };
    }

    const [tot, totAnt, dia, pags, canales, disp, paises] = await Promise.all([
      ga4Totales(rango.desde, rango.hasta),
      ga4Totales(rango.ant_desde, rango.ant_hasta),
      ga4Diario(rango.desde, rango.hasta),
      ga4Paginas(rango.desde, rango.hasta, 25),
      ga4Dimension("sessionDefaultChannelGroup", rango.desde, rango.hasta, 10),
      ga4Dimension("deviceCategory", rango.desde, rango.hasta, 5),
      ga4Dimension("country", rango.desde, rango.hasta, 12),
    ]);

    return {
      rango,
      configurado: true,
      propiedad: intelConfig.ga4Propiedad(),
      tot: {
        res: estadoFuente(tot),
        actual: tot.ok ? (filasDe(tot)[0] ?? {}) : {},
        anterior: totAnt.ok ? (filasDe(totAnt)[0] ?? {}) : {},
        zona: tot.ok ? (tot.datos!.meta.zona_horaria ?? null) : null,
        muestreo: tot.ok ? !!tot.datos!.meta.muestreo : false,
      },
      dia: { res: estadoFuente(dia), ...ga4SerieDiaria(filasDe(dia), rango.desde, rango.dias) },
      paginas: { res: estadoFuente(pags), filas: filasDe(pags) },
      dimensiones: [
        { titulo: "Canales de adquisición", dim: "sessionDefaultChannelGroup", res: estadoFuente(canales), filas: filasDe(canales) },
        { titulo: "Dispositivos", dim: "deviceCategory", res: estadoFuente(disp), filas: filasDe(disp) },
        { titulo: "Países", dim: "country", res: estadoFuente(paises), filas: filasDe(paises) },
      ],
    };
  },
};
