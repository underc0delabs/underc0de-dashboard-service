import cron from "node-cron";
import { DependencyManager } from "../dependencyManager.js";
import { IGamificationActions } from "../modules/gamification/core/actions/gamificationActionsProvider.js";
import { IGamificationRepository } from "../modules/gamification/infrastructure/repository/GamificationRepository.js";

const BATCH_SIZE = 200;

/**
 * Evalúa las insignias de todos los usuarios activos (sin datos del foro, que
 * solo se pueden leer con la sesión de cada usuario). Idempotente: solo inserta
 * lo que falta. Sirve para que el ranking cuente insignias de quien no abrió el
 * perfil y para otorgar "Aniversario" el día que corresponde.
 *
 * Opt-in: GAMIFICATION_BADGES_CRON_ENABLED=true. Horario configurable con
 * GAMIFICATION_BADGES_CRON (default 04:15 hora de Argentina).
 */
export const runGamificationBadgesSweep = async (dependencyManager: DependencyManager) => {
  const repository = dependencyManager.resolve(
    "gamificationRepository",
  ) as IGamificationRepository;
  const actions = dependencyManager.resolve("gamificationActions") as IGamificationActions;
  let afterId = 0;
  let processed = 0;
  let awarded = 0;
  for (;;) {
    const ids = await repository.listActiveUserIds(afterId, BATCH_SIZE);
    if (ids.length === 0) break;
    for (const id of ids) {
      try {
        awarded += (await actions.evaluateBadgesForUser(id)).length;
      } catch (error) {
        console.error(`[GAMIFICATION] Falló la evaluación del usuario ${id}`, error);
      }
      processed += 1;
    }
    afterId = ids[ids.length - 1];
  }
  return { processed, awarded };
};

export function startGamificationBadgesCron(dependencyManager: DependencyManager) {
  if (process.env.GAMIFICATION_BADGES_CRON_ENABLED !== "true") {
    return;
  }
  const expression = process.env.GAMIFICATION_BADGES_CRON?.trim() || "15 4 * * *";
  let running = false;
  const execute = async () => {
    if (running) return;
    running = true;
    try {
      const result = await runGamificationBadgesSweep(dependencyManager);
      console.info(
        `[GAMIFICATION] Insignias: processed=${result.processed} awarded=${result.awarded}`,
      );
    } catch (error) {
      console.error("[GAMIFICATION] Barrido de insignias falló", error);
    } finally {
      running = false;
    }
  };
  if (!cron.validate(expression)) {
    console.error(`[GAMIFICATION] Expresión cron inválida: ${expression}`);
    return;
  }
  cron.schedule(expression, execute, { timezone: "America/Argentina/Buenos_Aires" });
  console.info(`[GAMIFICATION] Cron de insignias activo (${expression}, hora de Argentina)`);
}
