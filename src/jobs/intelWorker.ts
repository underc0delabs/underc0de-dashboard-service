/**
 * Underc0de Intelligence — proceso aparte (pm2 app `underc0de-intel-worker`, ver ecosystem.config.cjs).
 *
 * Decisión: los agentes corren trabajos de hasta ~50 minutos con decenas de llamadas a la API de Claude
 * de hasta 10 minutos cada una, y los informes programados leen el foro, GA4 y Search Console. Si eso
 * corriera dentro de la API (underc0de-dashboard-service) podría frenar o tumbar el panel y la app, y
 * cada `pm2 restart` del deploy cortaría trabajos. Por eso va en su propio proceso, con instancia única
 * garantizada por un advisory lock de Postgres (conexión `pg` dedicada, ver agentes/bloqueo.ts).
 *
 * Hace lo que hacían los cron del PHP:
 *   - cada minuto: procesa la cola de trabajos de agentes (intel/agentes_worker.php)
 *       → solo si INTEL_WORKER_ENABLED=true
 *   - diario 07:15, semanal lunes 07:30, mensual día 1 07:45 (America/Argentina/Buenos_Aires):
 *     informes + limpieza + informe de mejora automático (intel/cron.php)
 *       → solo si INTEL_CRON_ENABLED=true
 * Ambos apagados por defecto hasta el corte (mientras el PHP siga corriendo sus propios cron).
 * Con todo apagado el proceso queda ocioso (no sale, para que pm2 no lo reinicie en bucle).
 *
 * Si el proceso se corta en medio de un trabajo, el trabajo queda EN_CURSO y la próxima pasada lo
 * marca con error ("El proceso se cortó…"), igual que el PHP.
 *
 * Ejecución manual de informes y encolado: src/jobs/intelCron.cli.ts.
 */
import "../polyfills.js";
import cron from "node-cron";
import { sequelize } from "../server/DbConnection.js";
import { intelConfig } from "../modules/intel/core/config.js";
import { agentesDepsReales, trabajoEjecutar } from "../modules/intel/infrastructure/agentes/claude.js";
import { colaDepsReales, procesarCola } from "../modules/intel/infrastructure/agentes/cola.js";
import { BLOQUEO_INFORME, BloqueoInstancia, conBloqueo } from "../modules/intel/infrastructure/agentes/bloqueo.js";
import { cronDepsReales, cronEjecutar, registrarProgramadas, ZONA_CRON } from "../modules/intel/infrastructure/agentes/programadas.js";
import { mcpHerramientas } from "../modules/intel/infrastructure/mcp/herramientas.js";
import type { TipoInforme } from "../modules/intel/infrastructure/informes.js";

const log = (m: string) => console.log(`[intel-worker] ${m}`);
const logErr = (m: string, e?: unknown) =>
  console.error(`[intel-worker] ${m}`, e === undefined ? "" : e instanceof Error ? `${e.name}: ${e.message}` : e);

const bloqueo = new BloqueoInstancia();
let apagando = false;
let enPasada = false;
let avisoSinBloqueo = false;

const asegurarInstancia = async (): Promise<boolean> => {
  const ok = await bloqueo.asegurar();
  if (!ok && !avisoSinBloqueo) {
    avisoSinBloqueo = true;
    log("otro proceso tiene el bloqueo de instancia única: este queda en espera.");
  }
  if (ok && avisoSinBloqueo) {
    avisoSinBloqueo = false;
    log("bloqueo de instancia única tomado.");
  }
  return ok;
};

/** Una pasada por la cola (cada minuto). */
const pasadaCola = async () => {
  if (apagando || enPasada) return;
  if (!intelConfig.habilitado() || !intelConfig.workerHabilitado()) return;
  if (!(await asegurarInstancia())) return;
  enPasada = true;
  try {
    const r = await procesarCola(
      colaDepsReales(
        // Las herramientas se arman por trabajo, como intel_mcp_herramientas() en el PHP.
        (t) => trabajoEjecutar(t, agentesDepsReales(mcpHerramientas())),
        () => apagando,
      ),
    );
    if (r.recuperados) log(`${r.recuperados} trabajo(s) cortado(s) marcados con error.`);
    if (r.ejecutados) log(`${r.ejecutados} trabajo(s) ejecutado(s).`);
  } catch (e) {
    logErr("falló la pasada por la cola:", e);
  } finally {
    enPasada = false;
  }
};

/** Un informe programado: requiere la instancia única y el bloqueo de su tipo (compartido con el CLI). */
const correrInforme = async (tipo: TipoInforme) => {
  if (apagando || !(await asegurarInstancia())) return;
  const r = await conBloqueo(BLOQUEO_INFORME[tipo], () =>
    cronEjecutar(tipo, null, cronDepsReales((l) => console.log(`[intel-cron] ${l}`))),
  );
  if (!r.tomado) console.error(`[intel-cron] Ya hay una ejecución ${tipo} en curso.`);
};

const apagar = async (senal: string) => {
  if (apagando) return;
  apagando = true;
  log(`${senal}: apagando${enPasada ? " (el trabajo en curso se marcará como cortado al volver)" : ""}.`);
  await bloqueo.liberar();
  await sequelize.close().catch(() => undefined);
  process.exit(0);
};
process.on("SIGTERM", () => void apagar("SIGTERM"));
process.on("SIGINT", () => void apagar("SIGINT"));
process.on("unhandledRejection", (e) => logErr("promesa rechazada sin manejar:", e));

const main = async () => {
  const cola = intelConfig.habilitado() && intelConfig.workerHabilitado();
  const informes = registrarProgramadas(cron, correrInforme);
  if (cola) {
    cron.schedule("* * * * *", () => pasadaCola(), { timezone: ZONA_CRON, name: "intel-cola-agentes" });
    void pasadaCola();
  }
  log(
    `iniciado. Módulo ${intelConfig.habilitado() ? "habilitado" : "DESHABILITADO"} · cola de agentes ${cola ? "activa" : "apagada (INTEL_WORKER_ENABLED)"} · informes ${
      informes.length ? `activos (${informes.join(", ")})` : "apagados (INTEL_CRON_ENABLED)"
    }.`,
  );
  if (cola || informes.length) await asegurarInstancia();
  // Mantiene vivo el proceso aunque no haya nada programado.
  setInterval(() => undefined, 1 << 30);
};

main().catch((e) => {
  logErr("no se pudo iniciar:", e);
  process.exit(1);
});
