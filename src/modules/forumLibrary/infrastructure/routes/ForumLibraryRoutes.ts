import { Router } from "express";
import { DependencyManager } from "../../../../dependencyManager.js";
import { IJwtValidator } from "../../../../middlewares/JwtValidator/core/IJwtValidator.js";
import { jwtOrAppKeyAuth } from "../../../../middlewares/JwtOrAppKeyAuth.js";
import { requireCronOrAdmin } from "../../../../middlewares/RequireCronOrAdmin.js";
import { createSimpleWindowRateLimiter } from "../../../../middlewares/simpleApiRateLimiter.js";
import { IForumLibraryService } from "../../core/forumLibraryService.js";
import { ForumLibraryControllers } from "../controllers/ForumLibraryControllers.js";
import { clientIp } from "../../../../middlewares/clientIp.js";

const getForumLibraryRoutes = (dependencyManager: DependencyManager) => {
  const jwtValidator = dependencyManager.resolve("jwtValidator") as IJwtValidator;
  const service = dependencyManager.resolve("forumLibraryService") as IForumLibraryService;
  const auth = [jwtOrAppKeyAuth(jwtValidator)];
  const c = ForumLibraryControllers(service);
  const forYouLimiter = createSimpleWindowRateLimiter({
    windowMs: 60_000,
    max: 30,
    key: (req) => `${(req as any).auth?.id ?? clientIp(req)}|forum-for-you`,
  });

  const router = Router();

  router.get("/forum/saved", auth, c.listSaved);
  router.post("/forum/saved", auth, c.addSaved);
  router.delete("/forum/saved/:topicId", auth, c.removeSaved);

  router.get("/forum/following", auth, c.listFollowing);
  router.post("/forum/following", auth, c.addFollowing);
  router.delete("/forum/following/:topicId", auth, c.removeFollowing);

  router.get("/forum/topics/:topicId/status", auth, c.topicStatus);
  router.get("/forum/for-you", [...auth, forYouLimiter], c.forYou);

  // Hook para el envío de push (X-Cron-Secret o admin). Ver docs/forum-saved-following-for-you.md
  router.get(
    "/cron/forum/followed-topic-replies",
    requireCronOrAdmin(jwtValidator),
    c.followedTopicReplies,
  );

  return router;
};

export default getForumLibraryRoutes;
