import { DependencyManager } from "../../../../dependencyManager.js";
import { IGamificationActions } from "../../core/actions/gamificationActionsProvider.js";
import { GamificationControllers } from "./GamificationControllers.js";

export const getGamificationControllers = (dependencyManager: DependencyManager) => {
  const actions = dependencyManager.resolve("gamificationActions") as IGamificationActions;
  return GamificationControllers(actions);
};
