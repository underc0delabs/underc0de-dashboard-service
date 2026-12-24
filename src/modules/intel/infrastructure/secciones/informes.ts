import { cantidadAlertas, quiereExportar, tipoInformeDe } from "../../core/vistas.js";
import { auditar } from "../auditoria.js";
import { fechaSql, informePorId } from "../datos.js";
import { dbRows } from "../db.js";
import { informeGenerar } from "../informes.js";
import { idDe, type IntelSeccion } from "./tipos.js";

/**
 * Sección "informes" (antes intel/vistas/informes.php): lista de informes diarios, semanales y
 * mensuales (?id= para ver uno), exportación JSON de un informe (?id=&export=1) y la acción
 * POST …/informes/generar { tipo: diario|semanal|mensual }. Los datos son siempre reales; el
 * análisis escrito (Markdown) lo agrega el agente de estrategia por MCP y el panel lo muestra escapado.
 */
export const seccion: IntelSeccion = {
  cargar: async ({ query }) => {
    const id = idDe(query.id);
    const inf = id ? await informePorId(id) : null;

    if (quiereExportar(query)) {
      return {
        exportar: inf ? { nombre: `intel_informe_${inf.tipo}`, filas: [inf.datos], meta: { id: inf.id }, formato: "json" } : null,
      };
    }

    const lista = await dbRows(
      `SELECT id, tipo, desde, hasta, alertas, (analisis IS NOT NULL) AS con_analisis, generado_en, generado_por
         FROM intel_informes ORDER BY hasta DESC, id DESC LIMIT 60`,
    );

    return {
      lista: lista.map((f) => ({
        id: f.id,
        tipo: f.tipo,
        desde: fechaSql(f.desde),
        hasta: fechaSql(f.hasta),
        alertas: cantidadAlertas(f.alertas),
        con_analisis: !!f.con_analisis,
        generado_en: f.generado_en,
        generado_por: f.generado_por,
      })),
      informe: inf
        ? {
            id: inf.id,
            tipo: inf.tipo,
            desde: inf.desde,
            hasta: inf.hasta,
            generado_en: inf.generado_en,
            generado_por: inf.generado_por,
            analisis: inf.analisis ?? null,
            datos: inf.datos && typeof inf.datos === "object" ? inf.datos : {},
            alertas: Array.isArray(inf.alertas) ? inf.alertas : [],
          }
        : null,
    };
  },
  acciones: {
    generar: async ({ body, actor }) => {
      const tipo = tipoInformeDe(body.tipo);
      const r = await informeGenerar(tipo, null, actor.usuario);
      await auditar(actor, "generar_informe", `${tipo} ${r.periodo.desde}…${r.periodo.hasta}`);
      return { tipo: "ok", mensaje: `Informe ${tipo} generado.`, id: r.id };
    },
  },
};
