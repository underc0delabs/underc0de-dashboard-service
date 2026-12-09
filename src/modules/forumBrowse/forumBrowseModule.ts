import { DependencyManager } from "../../dependencyManager.js";
import { ForumBrowseService } from "./core/forumBrowseService.js";
import { ForumBrowseSmfGateway } from "./infrastructure/ForumBrowseSmfGateway.js";

/** Registra forumBrowseService (secciones, búsqueda y temas del foro, solo lectura). */
export const ForumBrowseModuleInitializer = (dependencyManager: DependencyManager) => {
  dependencyManager.register("forumBrowseService", ForumBrowseService(ForumBrowseSmfGateway()));
};
