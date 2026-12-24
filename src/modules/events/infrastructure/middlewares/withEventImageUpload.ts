import { NextFunction, Request, Response } from "express";
import { ErrorResponse } from "../../../../helpers/api.js";
import { uploadEventImageMiddleware } from "./uploadEventImageMiddleware.js";

/**
 * Extensión real de la imagen según su contenido (JPG, PNG, GIF o WEBP), o null si no es una.
 * El tipo que manda el navegador no alcanza: el archivo queda público en /uploads/events y su
 * extensión decide cómo lo sirve el servidor.
 */
export const imageExtension = (b: Buffer | undefined): string | null => {
  if (!b || b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  const head = b.subarray(0, 6).toString("latin1");
  if (head === "GIF87a" || head === "GIF89a") return "gif";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
};

export const withEventImageUpload = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  uploadEventImageMiddleware(req, res, (error: unknown) => {
    if (error) {
      const message =
        error instanceof Error ? error.message : "Error al subir la imagen";
      ErrorResponse(res, new Error(message), 400);
      return;
    }
    const file = (req as any).file as Express.Multer.File | undefined;
    if (file) {
      const ext = imageExtension(file.buffer);
      if (!ext) {
        ErrorResponse(res, new Error("La foto no es una imagen válida (JPG, PNG, GIF o WEBP)."), 400);
        return;
      }
      // El nombre en disco sale de acá: nunca la extensión que eligió quien sube el archivo.
      file.originalname = `evento.${ext}`;
    }
    next();
  });
};
