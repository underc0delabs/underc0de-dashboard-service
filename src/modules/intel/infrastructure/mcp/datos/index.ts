import { IntelError } from "../../../core/errores.js";
import type { Herramienta, Herramientas } from "../herramientas.js";
import { INTEL_PAGES, PERMISOS_DATOS, SOLO_ADMIN, paginasIntel, tiene, tieneAlguno, type PermisosMcp } from "../permisos.js";
import { herramientasApp } from "./app.js";
import { herramientaResumen, herramientasAreas } from "./areas.js";
import { sanitizar } from "./sanitizar.js";
import type { DatosDeps, HerramientaDatos } from "./tipos.js";

export type { DatosDeps } from "./tipos.js";

/** Lo de Intelligence para resumen_general: cada conteo solo con la página que lo muestra. */
const resumenIntel = (d: DatosDeps) => async (p: PermisosMcp) => {
  const m = (rows: any[]) => Object.fromEntries(rows.map((r) => [String(r.estado), Number(r.cantidad) || 0]));
  const conteo = (tabla: string) => d.filas(`SELECT estado, COUNT(*) AS cantidad FROM ${tabla} GROUP BY 1 ORDER BY 2 DESC`).then(m);
  const out: Record<string, unknown> = {};
  if (tieneAlguno(p, ["intel-recomendaciones", "intel-seo", "intel-plan", "intel-agentes"])) out.recomendaciones = await conteo("intel_recomendaciones");
  if (tieneAlguno(p, ["intel-estudio", "intel-agentes"])) out.borradores = await conteo("intel_borradores");
  if (tieneAlguno(p, ["intel-oportunidades", "intel-agentes"])) out.oportunidades = await conteo("intel_oportunidades");
  return out;
};

/** Permisos cuya página muestra los datos personales de la herramienta, para estos argumentos. */
const piiDe = (h: HerramientaDatos) => (args: Record<string, any>): readonly string[] => {
  if (typeof h.piiCon === "function") return h.piiCon(args);
  if (Array.isArray(h.piiCon)) return h.piiCon;
  return h.permisos === "datos" ? [] : (h.permisos as readonly string[]);
};

/**
 * Herramientas de datos (solo lectura) del servidor MCP, en el formato de las de Intelligence.
 * La salida SIEMPRE pasa por sanitizar() (el router lo vuelve a aplicar). Los datos personales salen
 * solo si la cuenta tiene el permiso de la página del panel que los muestra (piiCon).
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
      datos: true,
      piiCon: piiDe(h),
      fn: async (args, ctx) => {
        // El router ya lo controló; esto es por si alguien llama la función directo (sin permisos: nada).
        const p = ctx.permisos;
        if (!p || !puedeUsar(t, p)) throw new IntelError("Tu cuenta no tiene permiso para esta herramienta.");
        const pii = verPii(t, args, p);
        return sanitizar(await h.fn(args, { pii, tiene: (k) => tiene(p, k), permisos: p }), { pii });
      },
    };
    out[nombre] = t;
  }
  return out;
};

/** Permisos que habilitan una herramienta (las de Intelligence sin lista: por página, ver PAGINAS_INTEL). */
export const permisosDe = (nombre: string, h: Pick<Herramienta, "permisos">): readonly string[] | "datos" =>
  h.permisos ?? paginasIntel(nombre);

/** ¿La cuenta puede ver y llamar la herramienta? */
export const puedeUsar = (h: Pick<Herramienta, "permisos">, p: PermisosMcp, nombre = ""): boolean => {
  const permisos = h.permisos ?? paginasIntel(nombre);
  // resumen_general: hace falta al menos una sección de datos o de Intelligence.
  if (permisos === "datos") return tieneAlguno(p, [...PERMISOS_DATOS, ...INTEL_PAGES]);
  return tieneAlguno(p, permisos);
};

/** ¿Ve los datos personales? Solo si tiene el permiso de una página del panel que los muestra. */
export const verPii = (h: Pick<Herramienta, "piiCon">, args: Record<string, any>, p: PermisosMcp): boolean =>
  !!h.piiCon && tieneAlguno(p, h.piiCon(args));

/** Texto para el error de "sin permiso". */
export const faltaPara = (h: Pick<Herramienta, "permisos">, nombre = ""): string => {
  const p = h.permisos ?? paginasIntel(nombre);
  if (p === "datos") return "alguna sección del panel";
  if (p.includes(SOLO_ADMIN)) return "cuenta Admin";
  return p.join(" o ");
};
