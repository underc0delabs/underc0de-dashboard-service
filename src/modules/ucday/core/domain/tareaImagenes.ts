import crypto from "crypto";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Imágenes de las tarjetas del kanban (antes uploads/tareas/ de tareas_api.php → subir_imagen).
 * Mismas reglas que PHP: JPG, PNG, GIF o WEBP, hasta 3 MB, nombre aleatorio. Además:
 * - el tipo se decide por el CONTENIDO (firma del archivo), no solo por la extensión;
 * - nada de SVG;
 * - nunca son públicas: se guardan fuera de public/ y se sirven con un enlace firmado de vida corta
 *   que solo genera un usuario con acceso a Underc0de Day (como los adjuntos de gestión).
 */
export const IMAGEN_MAX_BYTES = 3 * 1024 * 1024;
export const IMAGEN_EXTENSIONES = ["jpg", "jpeg", "png", "gif", "webp"] as const;
export type ImagenExt = "jpg" | "png" | "gif" | "webp";

export const IMAGEN_CONTENT_TYPES: Record<ImagenExt, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

export class ImagenError extends CodedError {
  constructor(code: string, message: string, status = 400) {
    super(code, message, status, "ImagenError");
  }
}

const startsWith = (buf: Buffer, bytes: number[], offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

/** Tipo real de la imagen por su firma, o null si no es una de las permitidas. */
export const tipoDeImagen = (b: Buffer): ImagenExt | null => {
  if (!Buffer.isBuffer(b)) return null;
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "jpg";
  const head6 = b.subarray(0, 6).toString("latin1");
  if (head6 === "GIF87a" || head6 === "GIF89a") return "gif";
  if (b.length >= 16 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") {
    return "webp";
  }
  return null;
};

export const extensionDe = (nombre: string): string => {
  const base = String(nombre ?? "").split(/[\\/]/).pop() ?? "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
};

export type ImagenSubida = { originalname: string; size: number; buffer: Buffer };

/** Valida la imagen subida y devuelve la extensión con la que se guarda (la del contenido). */
export const validarImagen = (file: ImagenSubida | undefined | null): ImagenExt => {
  if (!file || !Buffer.isBuffer(file.buffer) || file.size === 0 || file.buffer.length === 0) {
    throw new ImagenError(ERROR_CODES.UDY_IMG_UPLOAD_FAILED, "No se recibió la imagen.");
  }
  if (file.size > IMAGEN_MAX_BYTES || file.buffer.length > IMAGEN_MAX_BYTES) {
    throw new ImagenError(ERROR_CODES.UDY_IMG_TOO_LARGE, "La imagen supera los 3 MB.");
  }
  let ext = extensionDe(file.originalname);
  if (ext === "jpe") ext = "jpeg";
  // Sin extensión (por ejemplo un blob redimensionado en el navegador) se decide solo por el contenido.
  if (ext !== "" && !(IMAGEN_EXTENSIONES as readonly string[]).includes(ext)) {
    throw new ImagenError(ERROR_CODES.UDY_IMG_BAD_FORMAT, "Formato no permitido. Usá JPG, PNG, GIF o WEBP.");
  }
  const real = tipoDeImagen(file.buffer);
  if (!real) throw new ImagenError(ERROR_CODES.UDY_IMG_BAD_FORMAT, "El archivo no es una imagen válida.");
  return real;
};

/** Nombre en disco: tarea_<20 hex>.<ext>. */
export const nombreAleatorio = (ext: ImagenExt): string => `tarea_${crypto.randomBytes(10).toString("hex")}.${ext}`;

/** Solo nombres con el formato que generamos (nada de rutas ni otras extensiones). */
export const nombreEnDiscoValido = (nombre: unknown): nombre is string =>
  typeof nombre === "string" && /^tarea_[0-9a-f]{20}\.(jpg|png|gif|webp)$/.test(nombre);

export const contentTypeDe = (nombre: string): string =>
  IMAGEN_CONTENT_TYPES[(extensionDe(nombre) as ImagenExt)] ?? "application/octet-stream";

/* ---------- Enlaces firmados ---------- */

/** Vida del enlace: 10 a 15 minutos (bloques de 5 para que el navegador cachee). */
export const ENLACE_TTL_S = 600;
const BLOQUE_S = 300;

// Clave distinta de la de gestión: un enlace de un módulo nunca sirve en el otro.
const claveFirma = (secret: string) => crypto.createHash("sha256").update(`ucday-tareas-imagenes|${secret}`).digest();

const firmar = (secret: string, id: number, archivo: string, exp: number) =>
  crypto
    .createHmac("sha256", claveFirma(secret))
    .update(`${id}:${archivo}:${exp}`)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** La firma incluye el nombre en disco: si la imagen se borra, el enlace deja de servir. */
export const crearEnlace = (secret: string, id: number, archivo: string, nowMs = Date.now()): { exp: number; sig: string } => {
  if (!secret) throw new Error("Falta la clave para firmar enlaces");
  const now = Math.floor(nowMs / 1000);
  const exp = Math.ceil(now / BLOQUE_S) * BLOQUE_S + ENLACE_TTL_S;
  return { exp, sig: firmar(secret, id, archivo, exp) };
};

export const enlaceValido = (secret: string, id: number, archivo: string, exp: number, sig: string, nowMs = Date.now()): boolean => {
  if (!secret || !Number.isSafeInteger(exp) || typeof sig !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return false;
  const now = Math.floor(nowMs / 1000);
  if (exp < now || exp > now + ENLACE_TTL_S + BLOQUE_S) return false;
  const esperado = Buffer.from(firmar(secret, id, archivo, exp));
  const recibido = Buffer.from(sig);
  return esperado.length === recibido.length && crypto.timingSafeEqual(esperado, recibido);
};
