import { NextFunction, Request, Response } from "express";
import { defaultErrorCode, newErrorRef } from "../helpers/errorCodes.js";

/**
 * Toda respuesta JSON con status >= 400 sale con `code` y `ref`, aunque el que
 * respondió no los haya puesto (middlewares, res.status().json() directos), y
 * queda una línea en el log: "[ERR <ref>] <code> <status> <método> <ruta> - <mensaje>".
 */
export const errorCodesMiddleware = (req: Request, res: Response, next: NextFunction) => {
  const originalJson = res.json.bind(res);
  res.json = ((body: any) => {
    const status = res.statusCode;
    if (status >= 400 && body && typeof body === "object" && !Array.isArray(body)) {
      const path = (req.originalUrl || req.url || "").split("?")[0];
      const ref = typeof body.ref === "string" ? body.ref : newErrorRef();
      const code = typeof body.code === "string" ? body.code : defaultErrorCode(path, status);
      body = { ...body, code, ref };
      const msg = body.msg ?? body.message ?? body.error ?? "";
      const line = `[ERR ${ref}] ${code} ${status} ${req.method} ${path} - ${msg}`;
      if (status >= 500) console.error(line);
      else console.warn(line);
    }
    return originalJson(body);
  }) as any;
  next();
};
