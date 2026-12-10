import { Request, Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { optionalAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { clientIp } from "../../../../middlewares/clientIp.js";
import { IForumBrowseService } from "../../core/forumBrowseService.js";
import { ForumBrowseControllers } from "../ForumBrowseControllers.js";
import { ForumViewerResolver } from "../forumViewer.js";

/**
 * Secciones, búsqueda y lectura del foro (solo lectura). Contenido público para
 * todos; un usuario de la app con PRO activo ve además las secciones del grupo PRO
 * del foro (forumViewer.ts). Auth opcional: sin usuario válido, vista pública.
 *
 * Límites por minuto: por usuario (o por IP si no hay sesión) y un techo por IP más
 * alto, para no castigar a muchos usuarios detrás de la misma IP (CGNAT).
 */
const userOrIp = (req: Request) => {
  const id = Number((req as any).auth?.id);
  return Number.isSafeInteger(id) && id > 0 ? `u:${id}` : `ip:${clientIp(req)}`;
};

const limiters = (name: string, perUser: number, perIp: number) => [
  createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: perIp,
    key: (req) => `${clientIp(req)}|forum-${name}-ip`,
  }),
  createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: perUser,
    key: (req) => `${userOrIp(req)}|forum-${name}`,
  }),
];

const getForumBrowseRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const service = dependencyManager.resolve("forumBrowseService") as IForumBrowseService;
  const userRepository = dependencyManager.resolve("userRepository") as {
    getById: (id: string) => Promise<unknown>;
  };
  const c = ForumBrowseControllers(service, ForumViewerResolver(userRepository));
  const auth = optionalAuth(jwtValidator);
  const [listIp, listUser] = limiters("browse", 30, 120);
  const [searchIp, searchUser] = limiters("search", 10, 40);

  const router = Router();
  router.get("/forum/boards", listIp, auth, listUser, c.boards);
  router.get("/forum/search", searchIp, auth, searchUser, c.search);
  router.get("/forum/topics", listIp, auth, listUser, c.topics);
  // Un solo segmento: no pisa /forum/topics/:topicId/status (forumLibrary).
  router.get("/forum/topics/:topicId", listIp, auth, listUser, c.topic);
  return router;
};

export default getForumBrowseRoutes;
