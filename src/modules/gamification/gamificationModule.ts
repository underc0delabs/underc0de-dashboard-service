import { DependencyManager } from "../../dependencyManager.js";
import { getGamificationActions } from "./core/actions/gamificationActionsProvider.js";
import { ForumActivityGateway } from "./infrastructure/gateways/forumActivityGateway.js";
import { ForumDbGateway } from "./infrastructure/gateways/forumDbGateway.js";
import { GamificationRepository } from "./infrastructure/repository/GamificationRepository.js";

export const GamificationModuleInitializer = (dependencyManager: DependencyManager) => {
  const repository = GamificationRepository();
  dependencyManager.register("gamificationRepository", repository);
  dependencyManager.register(
    "gamificationActions",
    getGamificationActions(repository, ForumActivityGateway(), undefined, ForumDbGateway()),
  );
};
