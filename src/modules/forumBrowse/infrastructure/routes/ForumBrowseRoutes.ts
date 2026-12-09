import { Request, Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { optionalAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { clientIp } from "../../../../middlewares/clientIp.js";
import { IForumBrowseService } from "../../core/forumBrowseService.js";
import { ForumBrowseControllers } from "../ForumBrowseControllers.js";

/**
 * Secciones, búsqueda y lectura del foro (solo lectura, solo contenido público).
 * Auth opcional: la respuesta es la misma con o sin usuario; el usuario solo cuenta
 * para el límite de pedidos.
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
  const c = ForumBrowseControllers(service);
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
