import crypto from "crypto";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { extensionDe, limpiarNombreOriginal } from "../../../gestion/core/domain/archivos.js";

/**
 * Imágenes de Underc0de Day (logos de empresas; las capturas de tareas las suma el módulo de
 * tareas con el tipo "tarea"). Reglas de includes/upload.php: JPG, PNG, GIF o WEBP (nunca SVG),
 * hasta 3 MB, el contenido tiene que ser realmente una imagen y el nombre en disco es aleatorio.
 *
 * A diferencia del sistema viejo (bug 4), NO son públicas: se guardan fuera de la web y se sirven
 * solo con un enlace firmado de pocos minutos que pide un usuario con acceso a Underc0de Day.
 */
export type UcdayArchivoTipo = "logo" | "tarea";
export const UCDAY_ARCHIVO_TIPOS: readonly UcdayArchivoTipo[] = ["logo", "tarea"];
export const CARPETA: Record<UcdayArchivoTipo, string> = { logo: "logos", tarea: "tareas" };

export const IMAGEN_MAX_BYTES = 3 * 1024 * 1024;
export const IMAGEN_EXTENSIONES = ["jpg", "jpeg", "png", "gif", "webp"] as const;

export const IMAGEN_CONTENT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

const starts = (b: Buffer, bytes: number[]) => b.length >= bytes.length && bytes.every((x, i) => b[i] === x);

/** Tipo real por los primeros bytes (como getimagesize, solo los formatos permitidos). */
export const tipoImagen = (b: Buffer): "jpeg" | "png" | "gif" | "webp" | null => {
  if (starts(b, [0xff, 0xd8, 0xff])) return "jpeg";
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1"))) return "gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
};

export class UcdayImagenError extends CodedError {
  constructor(message: string) {
    super(ERROR_CODES.UDY_BAD_IMAGE, message, 400, "UcdayImagenError");
  }
}

export type ImagenSubida = { originalname: string; size: number; buffer: Buffer };
export type ImagenValidada = { ext: string; nombreOriginal: string; buffer: Buffer };

/** Valida una imagen subida. `label`: «Logo». Mensajes iguales a upload.php. */
export const validarImagen = (file: ImagenSubida, label = "Logo"): ImagenValidada => {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new UcdayImagenError(`No se pudo subir «${label}».`);
  }
  if (file.size > IMAGEN_MAX_BYTES || file.buffer.length > IMAGEN_MAX_BYTES) {
    throw new UcdayImagenError(`«${label}»: la imagen supera los 3 MB.`);
  }
  let ext = extensionDe(file.originalname);
  if (ext === "jpe") ext = "jpeg";
  if (!(IMAGEN_EXTENSIONES as readonly string[]).includes(ext)) {
    throw new UcdayImagenError(`«${label}»: formato no permitido. Usá JPG, PNG, GIF o WEBP.`);
  }
  const real = tipoImagen(file.buffer);
  if (!real) throw new UcdayImagenError(`«${label}»: el archivo no es una imagen válida.`);
  // Se guarda con la extensión del contenido real (un PNG llamado .jpg se sirve como PNG).
  const extReal = real === "jpeg" ? (ext === "jpeg" ? "jpeg" : "jpg") : real;
  return { ext: extReal, nombreOriginal: limpiarNombreOriginal(file.originalname), buffer: file.buffer };
};

/** Nombre en disco: <tipo>_<20 hex>.<ext>. */
export const nombreAleatorio = (tipo: UcdayArchivoTipo, ext: string): string =>
  `${tipo}_${crypto.randomBytes(10).toString("hex")}.${ext}`;

/** Nombre determinístico por contenido (la importación no duplica el mismo logo al re-correrse). */
export const nombrePorContenido = (tipo: UcdayArchivoTipo, ext: string, buffer: Buffer): string =>
  `${tipo}_${crypto.createHash("sha256").update(buffer).digest("hex").slice(0, 20)}.${ext}`;

export const nombreEnDiscoValido = (tipo: UcdayArchivoTipo, nombre: unknown): nombre is string => {
  if (typeof nombre !== "string") return false;
  const m = /^([a-z]+)_[0-9a-f]{20}\.([a-z]{3,4})$/.exec(nombre);
  return !!m && m[1] === tipo && (IMAGEN_EXTENSIONES as readonly string[]).includes(m[2]);
};

/* ---------- Enlaces firmados (como gestion/core/domain/archivos.ts, con otra clave) ---------- */

export const ENLACE_TTL_S = 600;
const BLOQUE_S = 300;

const claveFirma = (secret: string) => crypto.createHash("sha256").update(`ucday-archivos|${secret}`).digest();

const firmar = (secret: string, tipo: UcdayArchivoTipo, id: number, archivo: string, exp: number) =>
  crypto
    .createHmac("sha256", claveFirma(secret))
    .update(`${tipo}:${id}:${archivo}:${exp}`)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** La firma incluye el nombre en disco: si el archivo se reemplaza, el enlace viejo deja de servir. */
export const crearEnlace = (secret: string, tipo: UcdayArchivoTipo, id: number, archivo: string, nowMs = Date.now()) => {
  if (!secret) throw new Error("Falta la clave para firmar enlaces");
  const now = Math.floor(nowMs / 1000);
  const exp = Math.ceil(now / BLOQUE_S) * BLOQUE_S + ENLACE_TTL_S;
  return { exp, sig: firmar(secret, tipo, id, archivo, exp) };
};

export const enlaceValido = (
  secret: string,
  tipo: UcdayArchivoTipo,
  id: number,
  archivo: string,
  exp: number,
  sig: string,
  nowMs = Date.now(),
): boolean => {
  if (!secret || !Number.isSafeInteger(exp) || typeof sig !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return false;
  const now = Math.floor(nowMs / 1000);
  if (exp <= now || exp > now + ENLACE_TTL_S + BLOQUE_S) return false;
  const esperado = Buffer.from(firmar(secret, tipo, id, archivo, exp));
  const recibido = Buffer.from(sig);
  return esperado.length === recibido.length && crypto.timingSafeEqual(esperado, recibido);
};

/** URL relativa a la API (/api/v1/…) para el panel. */
export const urlEnlace = (tipo: UcdayArchivoTipo, id: number, e: { exp: number; sig: string }) =>
  `/ucday/archivos/${tipo}/${id}/${e.exp}/${e.sig}`;
