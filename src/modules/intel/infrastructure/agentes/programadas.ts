import { claudeConfigurado, intelConfig } from "../../core/config.js";
import { esFecha } from "../../core/fechas.js";
import { ACTOR_CRON, auditar } from "../auditoria.js";
import { cacheVaciar } from "../cache.js";
import { dbExec } from "../db.js";
import { informeGenerar, type TipoInforme } from "../informes.js";
import { trabajoEncolar } from "./trabajos.js";

/**
 * Tareas programadas de Intelligence: port de intel/cron.php.
 *   diario  07:15 todos los días  → informe de ayer + limpieza
 *   semanal 07:30 los lunes       → informe de los últimos 7 días
 *   mensual 07:45 el día 1        → informe del mes anterior + encola el informe de mejora de los agentes
 * Zona: America/Argentina/Buenos_Aires. Idempotente: volver a correrlo para el mismo período reemplaza
 * el informe (clave única tipo + período).
 *
 * Diferencia con el PHP: no se limpia `login_intentos` (esa tabla no existe en este backend; el login
 * del panel tiene su propio control de intentos).
 */

export const TIPOS_INFORME: readonly TipoInforme[] = ["diario", "semanal", "mensual"];
export const ZONA_CRON = "America/Argentina/Buenos_Aires";
export const HORARIOS: Record<TipoInforme, string> = {
  diario: "15 7 * * *",
  semanal: "30 7 * * 1",
  mensual: "45 7 1 * *",
};

export type CronDeps = {
  vaciarCache: () => Promise<unknown>;
  generar: typeof informeGenerar;
  auditar: typeof auditar;
  limpiarAuditoria: () => Promise<unknown>;
  automatico: () => boolean;
  configurado: () => boolean;
  encolar: (tarea: string, arg: string, origen: string, usuario: string) => Promise<{ id: number | null; error: string | null }>;
  log: (linea: string) => void;
};

export const cronDepsReales = (log: (l: string) => void = (l) => console.log(l)): CronDeps => ({
  // Datos frescos: se ignora la caché para el informe (se conservan los tokens de Google).
  vaciarCache: () => cacheVaciar({ conservarTokens: true }),
  generar: informeGenerar,
  auditar,
  limpiarAuditoria: () => dbExec(`DELETE FROM intel_auditoria WHERE creado_en < now() - INTERVAL '365 days'`),
  automatico: () => intelConfig.agentesAutomatico(),
  configurado: claudeConfigurado,
  encolar: (t, a, o, u) => trabajoEncolar(t, a, o, u),
  log,
});

/** Corre una tarea programada (lo que hacía `php cron.php <tipo> [YYYY-MM-DD]`). Devuelve el informe generado. */
export const cronEjecutar = async (tipo: TipoInforme, hasta: string | null, deps: CronDeps) => {
  if (!TIPOS_INFORME.includes(tipo)) throw new Error("Uso: diario|semanal|mensual [YYYY-MM-DD]");
  if (hasta !== null && !esFecha(hasta)) throw new Error("Fecha inválida.");

  await deps.vaciarCache();
  const r = await deps.generar(tipo, hasta, "cron");
  await deps.auditar(ACTOR_CRON, "cron_informe", `${tipo} ${r.periodo.desde}…${r.periodo.hasta} · ${r.alertas.length} alertas`);

  // Limpieza: auditoría de más de 1 año.
  await deps.limpiarAuditoria();

  deps.log(`Informe ${tipo} #${r.id} (${r.periodo.desde} … ${r.periodo.hasta}) · ${r.alertas.length} alertas`);
  for (const a of r.alertas) deps.log(`  [${a.nivel}] ${a.texto}`);

  // Informe mensual de mejora: lo arman los agentes sobre el informe recién generado.
  if (tipo === "mensual" && hasta === null && deps.automatico() && deps.configurado()) {
    const { id, error } = await deps.encolar("informe-mejora", "", "cron", "cron");
    deps.log(error ? `Informe de mejora no encolado: ${error}` : `Informe de mejora encolado (#${id})`);
  }
  return r;
};

/** Mínimo de node-cron que se usa (para poder inyectarlo en los tests). */
export type CronLib = {
  schedule: (expr: string, fn: () => unknown, opts: { timezone: string; name?: string }) => unknown;
};

/**
 * Registra los tres informes en node-cron si INTEL_CRON_ENABLED (y el módulo habilitado).
 * `correr(tipo)` es quien toma el bloqueo por tipo y llama a cronEjecutar.
 */
export const registrarProgramadas = (
  cron: CronLib,
  correr: (tipo: TipoInforme) => Promise<unknown>,
  flags: { cron: () => boolean; habilitado: () => boolean } = {
    cron: () => intelConfig.cronHabilitado(),
    habilitado: () => intelConfig.habilitado(),
  },
): TipoInforme[] => {
  if (!flags.habilitado() || !flags.cron()) return [];
  for (const tipo of TIPOS_INFORME) {
    cron.schedule(
      HORARIOS[tipo],
      async () => {
        try {
          await correr(tipo);
        } catch (e) {
          console.error(`[intel-cron] ${tipo}:`, e instanceof Error ? `${e.name}: ${e.message}` : e);
        }
      },
      { timezone: ZONA_CRON, name: `intel-informe-${tipo}` },
    );
  }
  return [...TIPOS_INFORME];
};
