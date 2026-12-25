import { IntelError } from "../../../core/errores.js";
import { tieneDatos, type Alcance } from "../alcances.js";
import type { Herramienta, Herramientas } from "../herramientas.js";
import { herramientasApp } from "./app.js";
import { herramientaResumen, herramientasAreas } from "./areas.js";
import { sanitizar } from "./sanitizar.js";
import type { DatosDeps, HerramientaDatos } from "./tipos.js";

export type { DatosDeps } from "./tipos.js";

/** Lo de Intelligence para resumen_general (estado de recomendaciones, borradores y oportunidades). */
const resumenIntel = (d: DatosDeps) => async () => {
  const [rec, bor, opo] = await Promise.all([
    d.filas(`SELECT estado, COUNT(*) AS cantidad FROM intel_recomendaciones GROUP BY 1 ORDER BY 2 DESC`),
    d.filas(`SELECT estado, COUNT(*) AS cantidad FROM intel_borradores GROUP BY 1 ORDER BY 2 DESC`),
    d.filas(`SELECT estado, COUNT(*) AS cantidad FROM intel_oportunidades GROUP BY 1 ORDER BY 2 DESC`),
  ]);
  const m = (rows: any[]) => Object.fromEntries(rows.map((r) => [String(r.estado), Number(r.cantidad) || 0]));
  return { recomendaciones: m(rec), borradores: m(bor), oportunidades: m(opo) };
};

/**
 * Herramientas de datos (solo lectura) del servidor MCP, en el formato de las de Intelligence.
 * La salida SIEMPRE pasa por sanitizar() con el pii del token (el router lo vuelve a aplicar).
 * Nunca se agregan a los agentes del panel (mcpHerramientas): solo al servidor MCP.
 */
export const mcpHerramientasDatos = (d: DatosDeps): Herramientas => {
  const todas: Record<string, HerramientaDatos> = {
    resumen_general: herramientaResumen(d, resumenIntel(d)),
    ...herramientasApp(d),
    ...herramientasAreas(d),
  };
  const out: Herramientas = {};
  for (const [nombre, h] of Object.entries(todas)) {
    const t: Herramienta = {
      descripcion: h.descripcion,
      esquema: h.esquema,
      escribe: false,
      permisos: h.permisos,
      requierePii: h.requierePii === true,
      fn: async (args, ctx) => {
        const alcances: ReadonlySet<Alcance> = ctx.alcances ?? new Set();
        // El router ya lo controló; esto es por si alguien llama la función directo.
        if (!puedeUsar(t, alcances)) throw new IntelError("Este token no tiene acceso a esta herramienta.");
        const pii = alcances.has("pii");
        return sanitizar(await h.fn(args, { pii, alcances }), { pii });
      },
    };
    out[nombre] = t;
  }
  return out;
};

/** ¿Los alcances alcanzan para ver y llamar la herramienta? */
export const puedeUsar = (h: Pick<Herramienta, "permisos" | "requierePii">, alcances: ReadonlySet<Alcance>): boolean => {
  const permisos = h.permisos ?? ["intel"];
  if (h.requierePii && !alcances.has("pii")) return false;
  // resumen_general: hace falta al menos una sección de datos (un token solo intel no gana herramientas nuevas).
  if (permisos === "datos") return tieneDatos(alcances);
  return permisos.some((k) => alcances.has(k));
};

/** Texto para el error de "sin alcance". */
export const faltaPara = (h: Pick<Herramienta, "permisos" | "requierePii">, alcances: ReadonlySet<Alcance>): string => {
  if (h.requierePii && !alcances.has("pii") && puedeUsar({ permisos: h.permisos }, alcances)) return "pii";
  const p = h.permisos ?? ["intel"];
  return p === "datos" ? "alguna sección de datos del panel" : p.join(" o ");
};
