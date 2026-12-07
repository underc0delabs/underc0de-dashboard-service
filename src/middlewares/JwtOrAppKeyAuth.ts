import { NextFunction, Request, Response } from "express";
import { IJwtValidator } from "./JwtValidator/core/IJwtValidator.js";

/**
 * Autenticación de las rutas que usa la app móvil.
 *
 * Antes, X-App-Auth-Key + X-User-Id bastaban para entrar como cualquier
 * usuario (la clave viaja dentro de la app). Ahora todo pasa por el
 * jwtValidator, que exige un Bearer válido y solo acepta X-User-Id si
 * coincide con ese token.
 */
export const jwtOrAppKeyAuth = (jwtValidator: IJwtValidator) => jwtValidator;

/**
 * Autenticación opcional: si llega un Bearer válido deja `req.auth`; si no hay
 * token o no es válido, sigue sin usuario (la ruta responde la vista pública).
 */
export const optionalAuth = (jwtValidator: IJwtValidator) => {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.header("authorization")?.trim()) {
      return next();
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      next();
    };
    // Si el validador rechaza, en vez de responder 401 seguimos sin usuario.
    const silentRes = {
      status: () => silentRes,
      json: () => {
        delete (req as any).auth;
        done();
        return silentRes;
      },
    } as unknown as Response;
    return (jwtValidator as any)(req, silentRes, done);
  };
};
