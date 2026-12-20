import { NextFunction, Request, Response } from "express";
import { ERROR_CODES } from "../helpers/errorCodes.js";
import { getActorId } from "../modules/connections/infrastructure/controllers/ConnectionControllers.js";

/**
 * Usar después de jwtValidator. Solo usuarios de la app que figuran en FeedModerators.
 *
 * - El id sale del token validado (getActorId), nunca del body, query ni headers.
 * - Los tokens del panel no pasan (getActorId devuelve NaN para isDashboardUser): los admins
 *   moderan por /feed/admin/*; así un AdminUsers.id nunca se confunde con un Users.id.
 * - El rol se consulta en la base en cada request (sin caché): quitarlo en el panel corta
 *   el acceso en la siguiente llamada. Si la consulta falla, se niega (fail closed).
 */
export const requireFeedModerator =
  (isFeedModerator: (userId: number) => Promise<boolean>) => (req: Request, res: Response, next: NextFunction) => {
    res.set("Cache-Control", "private, no-store");
    const deny = () =>
      res.status(403).json({
        status: 403,
        success: false,
        msg: "Solo los moderadores del feed pueden hacer esto",
        code: ERROR_CODES.FEED_NOT_MODERATOR,
      });
    const id = getActorId(req);
    if (!Number.isSafeInteger(id) || id <= 0) return deny();
    isFeedModerator(id)
      .then((ok) => (ok ? next() : deny()))
      .catch(() => deny());
  };
