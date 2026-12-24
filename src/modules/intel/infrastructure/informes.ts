import { intelConfig } from "../core/config.js";
import { textoError } from "../core/errores.js";
import { informePeriodo, sumarDias } from "../core/fechas.js";
import { informeGuardar, recListar } from "./datos.js";
import { dbRows, dbValue } from "./db.js";
import { ga4Configurado, ga4Paginas, ga4Totales, gscConfigurado, gscConsulta, gscOportunidades } from "./google.js";
import { puente, type FuenteResultado } from "./puente.js";
import { gscRango } from "../core/fechas.js";

/**
 * Generación de informes (port de intel/informes.php). Determinista: solo junta datos reales del
 * puente, GA4, Search Console y las tablas del módulo. Si una fuente falla, el informe lo dice;
 * nunca rellena con valores inventados.
 */
export type TipoInforme = "diario" | "semanal" | "mensual";
export type Alerta = { nivel: "alta" | "media"; texto: string };

const DIAS_ES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

/** Las N franjas día+hora con más actividad. Igual que intel_top_franjas(). */
export const topFranjas = (matriz: number[][], dias: string[], n = 5) => {
  const todas: Array<{ dia: string; hora: number; valor: number }> = [];
  matriz.forEach((fila, d) =>
    fila.forEach((v, hora) => {
      if (v > 0) todas.push({ dia: dias[d] ?? "", hora, valor: v });
    }),
  );
  todas.sort((a, b) => b.valor - a.valor);
  return todas.slice(0, n);
};

const fuente = <T>(res: FuenteResultado, extraer: (d: any) => T) =>
  res.ok ? { ok: true as const, datos: extraer(res.datos) } : { ok: false as const, error: textoError(String(res.error)) };

export const informeGenerar = async (tipo: TipoInforme, hasta: string | null = null, por = "cron") => {
  const p = informePeriodo(tipo, hasta);
  const par = { desde: p.desde, hasta: p.hasta };
  const d: Record<string, any> = { tipo, periodo: p, zona_horaria: intelConfig.zonaHoraria(), generado: new Date().toISOString() };
  const alertas: Alerta[] = [];

  // Foro (puente)
  const resumen = await puente("resumen", par);
  d.foro = fuente(resumen, (x) => ({ periodo: x.periodo, anterior: x.anterior, totales: x.totales, foros_mas_activos: x.foros_mas_activos }));
  if (resumen.ok) {
    const per = resumen.datos.periodo;
    const ant = resumen.datos.anterior;
    if (ant.mensajes >= 20 && per.mensajes < ant.mensajes * 0.6) {
      alertas.push({
        nivel: "alta",
        texto: `Los mensajes cayeron ${Math.round((1 - per.mensajes / ant.mensajes) * 100)}% frente al período anterior (${ant.mensajes} → ${per.mensajes}).`,
      });
    }
    if (ant.usuarios_nuevos >= 10 && per.usuarios_nuevos < ant.usuarios_nuevos * 0.5) {
      alertas.push({
        nivel: "media",
        texto: `Los registros cayeron de ${ant.usuarios_nuevos} a ${per.usuarios_nuevos}. Revisar el proceso de registro.`,
      });
    }
  } else {
    alertas.push({ nivel: "alta", texto: `No se pudieron leer los datos del foro: ${textoError(String(resumen.error))}` });
  }

  d.temas_top = fuente(await puente("temas_top", { ...par, orden: "respuestas", filtro: "creados", limite: 10 }), (x) => x.temas);
  d.usuarios_top = fuente(await puente("usuarios_top", { ...par, limite: 10 }), (x) => x.usuarios);

  // Horarios: para el semanal y el mensual se usan 90 días para tener una muestra útil.
  if (tipo !== "diario") {
    const h90 = { desde: sumarDias(p.hasta, -89), hasta: p.hasta };
    d.horarios = fuente(await puente("actividad_hora", h90), (x) => {
      const comb: number[][] = (x.temas as number[][]).map((fila, i) => fila.map((v, h) => v * 2 + x.respuestas[i][h]));
      return { ventana: "90 días", franjas: topFranjas(comb, x.dias ?? DIAS_ES, 5) };
    });
  }

  // Errores del foro
  const err = await puente("errores", { ...par, limite: 10 });
  d.errores = fuente(err, (x) => ({ total: x.meta.total, por_tipo: x.por_tipo, grupos: (x.grupos ?? []).slice(0, 10) }));
  if (err.ok) {
    const errAnt = await puente("errores", { desde: sumarDias(p.desde, -7), hasta: sumarDias(p.desde, -1), limite: 1 });
    if (errAnt.ok) {
      const promedio = (errAnt.datos.meta.total / 7) * p.dias;
      const total = err.datos.meta.total;
      if (total >= 20 && total > promedio * 3) {
        alertas.push({ nivel: "alta", texto: `Pico de errores: ${total} en el período (promedio esperado ~${Math.round(promedio)}).` });
      }
    }
  }

  // Google Analytics 4
  if (ga4Configurado()) {
    const ga = await ga4Totales(p.desde, p.hasta);
    const gaA = await ga4Totales(sumarDias(p.desde, -p.dias), sumarDias(p.desde, -1));
    d.ga4 = fuente(ga, (x) => ({ periodo: x.filas[0] ?? {}, anterior: gaA.ok ? (gaA.datos!.filas[0] ?? {}) : null }));
    d.ga4_paginas = fuente(await ga4Paginas(p.desde, p.hasta, 10), (x) => x.filas);
    if (ga.ok && gaA.ok) {
      const s1 = Number(ga.datos!.filas[0]?.sessions ?? 0);
      const s0 = Number(gaA.datos!.filas[0]?.sessions ?? 0);
      if (s0 >= 100 && s1 < s0 * 0.7) {
        alertas.push({ nivel: "alta", texto: `Las sesiones de GA4 cayeron ${Math.round((1 - s1 / s0) * 100)}% (${s0} → ${s1}).` });
      }
    }
  } else {
    d.ga4 = { ok: false, error: "Google Analytics 4 no está configurado." };
  }

  // Search Console (datos finales: termina 3 días antes)
  if (gscConfigurado()) {
    const gr = gscRango({ hasta: p.hasta, dias: Math.max(7, p.dias) });
    const q = await gscConsulta(gr.desde, gr.hasta, ["query"], 500);
    d.gsc = fuente(q, (x) => ({
      rango: gr,
      top_consultas: x.filas.slice(0, 10),
      oportunidades: gscOportunidades(x.filas).slice(0, 10),
    }));
  } else {
    d.gsc = { ok: false, error: "Search Console no está configurado." };
  }

  // Recomendaciones, oportunidades y borradores
  const abiertas = await recListar({ estado: "NEW" }, 10);
  d.recomendaciones_prioritarias = abiertas.filas.map((r) => ({
    id: r.id,
    agente: r.agente,
    titulo: r.titulo,
    prioridad: r.prioridad,
    confianza: r.confianza,
    esfuerzo: r.esfuerzo,
    estado: r.estado,
  }));
  d.resultados_medidos = await dbRows(
    `SELECT id, titulo, resultado, variacion, confianza_resultado FROM intel_recomendaciones
      WHERE estado = 'MEASURED' AND actualizado_en > now() - interval '30 days' ORDER BY actualizado_en DESC LIMIT 10`,
  );
  d.oportunidades_nuevas = Number(await dbValue(`SELECT COUNT(*) FROM intel_oportunidades WHERE estado = 'nueva'`));
  d.borradores_por_aprobar = Number(await dbValue(`SELECT COUNT(*) FROM intel_borradores WHERE estado = 'READY_FOR_APPROVAL'`));
  d.ejecuciones_con_error = await dbRows(
    `SELECT agente, tarea, error, inicio FROM intel_ejecuciones
      WHERE estado = 'error' AND inicio > now() - interval '7 days' ORDER BY inicio DESC LIMIT 10`,
  );
  if (d.ejecuciones_con_error.length) {
    alertas.push({ nivel: "media", texto: `${d.ejecuciones_con_error.length} ejecución(es) de agentes con error en los últimos 7 días.` });
  }

  const id = await informeGuardar(tipo, p.desde, p.hasta, d, alertas, por);
  return { id, periodo: p, alertas };
};
