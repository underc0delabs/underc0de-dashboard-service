import crypto from "crypto";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Archivos adjuntos de la gestión interna: logo y contrato de empresas, CV de pasantes y flyer
 * de publicaciones. Mismas reglas que includes/helpers.php + config.php del sistema en PHP:
 * extensión permitida, tamaño máximo, contenido que coincide con la extensión, nombre aleatorio.
 *
 * Los archivos NUNCA son públicos: se guardan fuera de public/ y se sirven solo con un enlace
 * firmado de vida corta que pide un usuario del panel con rol de gestión (ver GestionE3Routes).
 */
export type ArchivoTipo = "logo" | "contrato" | "cv" | "flyer";
export const ARCHIVO_TIPOS: readonly ArchivoTipo[] = ["logo", "contrato", "cv", "flyer"];

type TipoConfig = {
  /** Carpeta dentro del directorio de archivos (la misma que uploads/ en PHP). */
  carpeta: string;
  extensiones: readonly string[];
  maxBytes: number;
  /** Texto para los mensajes ("el logo", "el CV"…). */
  nombre: string;
  /** Mensaje cuando el contenido no coincide con la extensión (igual que PHP). */
  contenidoInvalido: string;
};

const MB = 1024 * 1024;

export const ARCHIVO_CONFIG: Record<ArchivoTipo, TipoConfig> = {
  logo: {
    carpeta: "logos",
    extensiones: ["png", "jpg", "jpeg", "svg"],
    maxBytes: 2 * MB,
    nombre: "logo",
    contenidoInvalido: "El archivo no parece ser una imagen válida (PNG o JPG).",
  },
  contrato: {
    carpeta: "contratos",
    extensiones: ["pdf", "doc", "docx", "png", "jpg", "jpeg"],
    maxBytes: 5 * MB,
    nombre: "contrato",
    contenidoInvalido: "El archivo no parece ser un contrato válido (PDF, imagen o Word).",
  },
  cv: {
    carpeta: "cv",
    extensiones: ["pdf", "png", "jpg", "jpeg", "doc", "docx"],
    maxBytes: 5 * MB,
    nombre: "CV",
    contenidoInvalido: "El archivo no parece ser un CV válido (PDF, imagen o Word).",
  },
  flyer: {
    carpeta: "flyers",
    extensiones: ["png", "jpg", "jpeg", "pdf"],
    maxBytes: 5 * MB,
    nombre: "flyer",
    contenidoInvalido: "El archivo no parece ser un flyer válido (imagen o PDF).",
  },
};

/** El más grande de todos: límite de multer (después se controla por tipo). */
export const ARCHIVO_MAX_BYTES = 5 * MB;

export const CONTENT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export class ArchivoError extends CodedError {
  constructor(code: string, message: string, status = 400) {
    super(code, message, status, "ArchivoError");
  }
}

export const extensionDe = (nombre: string): string => {
  const base = String(nombre ?? "").split(/[\\/]/).pop() ?? "";
  const i = base.lastIndexOf(".");
  return i > 0 || (i === 0 && base.length > 1) ? base.slice(i + 1).toLowerCase() : "";
};

const startsWith = (buf: Buffer, bytes: number[]) =>
  buf.length >= bytes.length && bytes.every((b, i) => buf[i] === b);

const isPng = (b: Buffer) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isJpeg = (b: Buffer) => startsWith(b, [0xff, 0xd8, 0xff]);
const isPdf = (b: Buffer) => b.subarray(0, 5).toString("latin1") === "%PDF-";
/** Word 97-2003 (.doc): contenedor OLE2 / CDFV2. */
const isOle = (b: Buffer) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/**
 * Nombres de las entradas de un ZIP leyendo su directorio central (sin descomprimir nada).
 * null si no es un ZIP bien formado.
 */
export const zipEntryNames = (b: Buffer): string[] | null => {
  if (!startsWith(b, [0x50, 0x4b, 0x03, 0x04])) return null;
  // Fin del directorio central: firma 06054b50, en los últimos 22 + 65535 bytes.
  const min = Math.max(0, b.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = b.length - 22; i >= min; i--) {
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const total = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let n = 0; n < total; n++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) return null;
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    if (p + 46 + nameLen > b.length) return null;
    names.push(b.subarray(p + 46, p + 46 + nameLen).toString("utf8"));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
};

const isDocx = (b: Buffer) => {
  const names = zipEntryNames(b);
  return !!names && names.includes("word/document.xml") && names.includes("[Content_Types].xml");
};

/** Como subir_logo() de PHP: texto (sin bytes nulos) que tiene "<svg" en los primeros 4 KB. */
const isSvg = (b: Buffer) => {
  const head = b.subarray(0, 4096);
  if (head.includes(0)) return false;
  return /<svg/i.test(head.toString("utf8"));
};

/** El contenido real del archivo corresponde a su extensión (archivo_coincide_con_extension de PHP). */
export const contenidoCoincide = (buf: Buffer, ext: string): boolean => {
  switch (ext) {
    case "png":
      return isPng(buf);
    case "jpg":
    case "jpeg":
      return isJpeg(buf);
    case "pdf":
      return isPdf(buf);
    case "doc":
      return isOle(buf);
    case "docx":
      return isDocx(buf);
    case "svg":
      return isSvg(buf);
    default:
      return false;
  }
};

export type ArchivoSubido = { originalname: string; size: number; buffer: Buffer };
export type ArchivoValidado = { tipo: ArchivoTipo; ext: string; nombreOriginal: string; buffer: Buffer };

/** Nombre original para mostrar/descargar: sin rutas ni caracteres de control, hasta 255. */
export const limpiarNombreOriginal = (nombre: string): string => {
  const base = String(nombre ?? "").split(/[\\/]/).pop() ?? "";
  const limpio = base.replace(/[\u0000-\u001f\u007f"]/g, "").trim();
  return (limpio || "archivo").slice(0, 255);
};

/** Valida un archivo subido (subir_logo / subir_contrato / subir_cv / subir_flyer). */
export const validarArchivo = (tipo: ArchivoTipo, file: ArchivoSubido): ArchivoValidado => {
  const cfg = ARCHIVO_CONFIG[tipo];
  if (!file || !Buffer.isBuffer(file.buffer) || file.size === 0 || file.buffer.length === 0) {
    throw new ArchivoError(ERROR_CODES.GAR_UPLOAD_FAILED, `Hubo un problema al subir el ${cfg.nombre}. Probá de nuevo.`);
  }
  if (file.size > cfg.maxBytes || file.buffer.length > cfg.maxBytes) {
    throw new ArchivoError(
      ERROR_CODES.GAR_TOO_LARGE,
      `El ${cfg.nombre} supera el tamaño máximo de ${cfg.maxBytes / MB} MB.`,
    );
  }
  const ext = extensionDe(file.originalname);
  if (!cfg.extensiones.includes(ext)) {
    throw new ArchivoError(
      ERROR_CODES.GAR_BAD_EXTENSION,
      `Formato de ${cfg.nombre} no permitido. Usá: ${cfg.extensiones.join(", ").toUpperCase()}.`,
    );
  }
  if (!contenidoCoincide(file.buffer, ext)) {
    const msg = ext === "svg" ? "El archivo no parece ser un SVG válido." : cfg.contenidoInvalido;
    throw new ArchivoError(ERROR_CODES.GAR_BAD_CONTENT, msg);
  }
  return { tipo, ext, nombreOriginal: limpiarNombreOriginal(file.originalname), buffer: file.buffer };
};

/** Nombre en disco: <tipo>_<20 hex>.<ext> (como PHP). */
export const nombreAleatorio = (tipo: ArchivoTipo, ext: string): string =>
  `${tipo}_${crypto.randomBytes(10).toString("hex")}.${ext}`;

/** Solo nombres con el formato que generamos: nada de rutas, puntos raros ni otras extensiones. */
export const nombreEnDiscoValido = (tipo: ArchivoTipo, nombre: unknown): nombre is string => {
  if (typeof nombre !== "string") return false;
  const m = /^([a-z]+)_[0-9a-f]{20}\.([a-z]{3,4})$/.exec(nombre);
  return !!m && m[1] === tipo && ARCHIVO_CONFIG[tipo].extensiones.includes(m[2]);
};

/** Cómo se sirve: imágenes (y SVG) inline; PDF de flyer, CV, contrato y Word como descarga. */
export const disposicionDe = (tipo: ArchivoTipo, ext: string): "inline" | "attachment" => {
  if (tipo === "logo") return "inline";
  if (tipo === "flyer") return ext === "pdf" ? "attachment" : "inline";
  return "attachment";
};

/** Content-Disposition seguro: nombre ASCII de respaldo + UTF-8 (RFC 6266 / 5987), como cabecera_descarga(). */
export const contentDisposition = (disposicion: "inline" | "attachment", nombre: string): string => {
  const limpio = String(nombre ?? "").replace(/[\r\n\0"]/g, "");
  const ascii =
    limpio
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^A-Za-z0-9._\- ]/g, "_")
      .trim() || "archivo";
  const utf8 = encodeURIComponent(limpio || "archivo").replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposicion}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
};

/* ---------- Enlaces firmados ---------------------------------------- */

/** Vida del enlace: 10 a 15 minutos (se redondea a bloques de 5 para que el navegador cachee). */
export const ENLACE_TTL_S = 600;
const BLOQUE_S = 300;

const claveFirma = (secret: string) => crypto.createHash("sha256").update(`gestion-archivos|${secret}`).digest();

const firmar = (secret: string, tipo: ArchivoTipo, id: number, archivo: string, exp: number) =>
  crypto
    .createHmac("sha256", claveFirma(secret))
    .update(`${tipo}:${id}:${archivo}:${exp}`)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export type Enlace = { exp: number; sig: string };

/** La firma incluye el nombre en disco: si el archivo se reemplaza, el enlace viejo deja de servir. */
export const crearEnlace = (secret: string, tipo: ArchivoTipo, id: number, archivo: string, nowMs = Date.now()): Enlace => {
  if (!secret) throw new Error("Falta la clave para firmar enlaces");
  const now = Math.floor(nowMs / 1000);
  const exp = Math.ceil(now / BLOQUE_S) * BLOQUE_S + ENLACE_TTL_S;
  return { exp, sig: firmar(secret, tipo, id, archivo, exp) };
};

export const enlaceValido = (
  secret: string,
  tipo: ArchivoTipo,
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
