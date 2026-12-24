/**
 * Underc0de Intelligence — ejecución manual (lo que hacían `php intel/cron.php` y
 * `php intel/agentes_worker.php encolar`). No depende de INTEL_CRON_ENABLED / INTEL_WORKER_ENABLED.
 *
 *   node build/jobs/intelCron.cli.js diario|semanal|mensual [YYYY-MM-DD]   → genera el informe
 *   node build/jobs/intelCron.cli.js encolar <tarea> [argumento]           → encola un trabajo de agentes
 *
 * Un informe de cada tipo a la vez (mismo bloqueo que el worker). Con fecha, el mensual no encola el
 * informe de mejora (igual que el PHP). Los trabajos encolados los ejecuta el worker
 * (underc0de-intel-worker) cuando INTEL_WORKER_ENABLED=true.
 */
import "../polyfills.js";
import { sequelize } from "../server/DbConnection.js";
import { intelConfig } from "../modules/intel/core/config.js";
import { esFecha } from "../modules/intel/core/fechas.js";
import { BLOQUEO_INFORME, conBloqueo } from "../modules/intel/infrastructure/agentes/bloqueo.js";
import { cronDepsReales, cronEjecutar, TIPOS_INFORME } from "../modules/intel/infrastructure/agentes/programadas.js";
import { trabajoEncolar } from "../modules/intel/infrastructure/agentes/trabajos.js";
import type { TipoInforme } from "../modules/intel/infrastructure/informes.js";

const salir = async (codigo: number, mensaje?: string, error = false) => {
  if (mensaje) (error ? console.error : console.log)(mensaje);
  await sequelize.close().catch(() => undefined);
  process.exit(codigo);
};

const [accion = "", a1, a2] = process.argv.slice(2);

try {
  if (!intelConfig.habilitado()) await salir(0, "Módulo deshabilitado.", true);
  if (accion === "encolar") {
    const { id, error } = await trabajoEncolar(String(a1 ?? ""), String(a2 ?? ""), "cron", "cron");
    if (error) await salir(1, error, true);
    await salir(0, `Encolado #${id}`);
  }

  if (!TIPOS_INFORME.includes(accion as TipoInforme)) {
    await salir(2, "Uso: intelCron.cli.js diario|semanal|mensual [YYYY-MM-DD] | encolar <tarea> [argumento]", true);
  }
  const hasta = a1 ?? null;
  if (hasta !== null && !esFecha(hasta)) await salir(2, "Fecha inválida.", true);

  const tipo = accion as TipoInforme;
  const r = await conBloqueo(BLOQUEO_INFORME[tipo], () => cronEjecutar(tipo, hasta, cronDepsReales()));
  if (!r.tomado) await salir(0, `Ya hay una ejecución ${tipo} en curso.`, true);
  await salir(0);
} catch (e) {
  await salir(1, `[intel-cron] ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`, true);
}
