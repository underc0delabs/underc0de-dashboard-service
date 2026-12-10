import { DependencyManager } from "../../dependencyManager.js";
import { ForumBrowseService } from "./core/forumBrowseService.js";
import { ForumBrowseSmfGateway } from "./infrastructure/ForumBrowseSmfGateway.js";
import { forumProGroupId } from "./infrastructure/forumViewer.js";

/** Registra forumBrowseService (secciones, búsqueda y temas del foro, solo lectura). */
export const ForumBrowseModuleInitializer = (dependencyManager: DependencyManager) => {
  const gateway = ForumBrowseSmfGateway({ proGroupId: forumProGroupId });
  dependencyManager.register("forumBrowseService", ForumBrowseService(gateway, { proGroupId: forumProGroupId }));
};
