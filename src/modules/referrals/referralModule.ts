import { DependencyManager } from "../../dependencyManager.js";
import type { IRaffleRepository } from "../raffles/infrastructure/repository/RaffleRepository.js";
import { ReferralActions } from "./core/actions/referralActions.js";
import { ReferralRepository } from "./infrastructure/repository/ReferralRepository.js";

/** Debe inicializarse después de RaffleModuleInitializer (usa raffleRepository). */
export const ReferralModuleInitializer = (dependencyManager: DependencyManager) => {
  const referralRepository = ReferralRepository();
  const raffleRepository = dependencyManager.resolve(
    "raffleRepository",
  ) as IRaffleRepository;
  dependencyManager.register("referralRepository", referralRepository);
  dependencyManager.register(
    "referralActions",
    ReferralActions(referralRepository, raffleRepository),
  );
};
