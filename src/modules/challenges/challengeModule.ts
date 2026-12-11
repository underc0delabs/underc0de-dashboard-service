import { DependencyManager } from "../../dependencyManager.js";
import { recordDailyActivity } from "../userActivity/recordDailyActivity.js";
import { getChallengeActions } from "./core/actions/challengeActions.js";
import { readFlagSecret } from "./core/domain/flag.js";
import { ChallengeRepository } from "./infrastructure/ChallengeRepository.js";

/**
 * Reto del día (mini-CTF diario validado por flag). Jugar (mandar un intento, correcto o
 * no) registra la actividad del día: cuenta para la racha igual que abrir la app.
 */
export const ChallengeModuleInitializer = (dependencyManager: DependencyManager) => {
  dependencyManager.register(
    "challengeActions",
    getChallengeActions({
      repository: ChallengeRepository(),
      flagSecret: () => readFlagSecret(),
      onPlayed: (userId) => recordDailyActivity(userId),
    }),
  );
};
