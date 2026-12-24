import zlib from "zlib";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Base de conocimiento del Asistente IA (antes includes/kb.php): extracción de TEXTO de los archivos
 * subidos. No se guarda el binario, solo el texto (es lo único que usa el asistente).
 * - txt, md, csv, log, json, text: texto plano (UTF-8 o, si no lo es, Windows-1252).
 * - docx: word/document.xml del ZIP (párrafos → saltos de línea).
 * - pdf: mejor esfuerzo, como PHP (streams FlateDecode, operadores Tj/TJ). Los escaneados no se leen.
 *
 * Defensas: tamaño máximo del archivo, tope de lo que se descomprime (zip/zlib bomb) y del texto guardado.
 */
export const KB_ARCHIVO_MAX_BYTES = 12 * 1024 * 1024;
/** Lo máximo que se descomprime de un stream o de document.xml. */
export const KB_DESCOMPRIMIDO_MAX = 32 * 1024 * 1024;
/** Lo máximo de texto que se guarda por archivo (el asistente usa a lo sumo KB_CONTEXTO_MAX en total). */
export const KB_TEXTO_MAX = 1_000_000;

/** Texto libre (kb_texto; hoy ~20.000). El body JSON de la API admite 100 KB. */
export const KB_TEXTO_LIBRE_MAX = 80_000;
export const KB_EXTENSIONES = ["txt", "md", "csv", "log", "json", "text", "docx", "pdf"] as const;

export class KbError extends CodedError {
  constructor(code: string, message: string, status = 400) {
    super(code, message, status, "KbError");
  }
}

export const kbLen = (s: string): number => Array.from(s).length;

const extensionDe = (nombre: string): string => {
  const base = String(nombre ?? "").split(/[\\/]/).pop() ?? "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
};

/** Nombre para mostrar: sin rutas ni caracteres de control, hasta 255. */
export const limpiarNombre = (nombre: string): string => {
  const base = String(nombre ?? "").split(/[\\/]/).pop() ?? "";
  const limpio = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return Array.from(limpio || "documento").slice(0, 255).join("");
};

/** Sin bytes nulos ni caracteres de control raros (Postgres no acepta \0 en text). */
const limpiarTexto = (s: string): string => s.replace(/\u0000/g, "").replace(/[\u0001-\u0008\u000b\u000e-\u001f\u007f]/g, "");

const recortar = (s: string): string => {
  const chars = Array.from(s);
  return chars.length > KB_TEXTO_MAX ? chars.slice(0, KB_TEXTO_MAX).join("") : s;
};

/** kb_to_utf8: si no es UTF-8 válido se interpreta como Windows-1252 / ISO-8859-1. */
export const aUtf8 = (buf: Buffer): string => {
  const utf8 = buf.toString("utf8");
  if (!utf8.includes("\uFFFD") || Buffer.from(utf8, "utf8").equals(buf)) return utf8.replace(/^\uFEFF/, "");
  return buf.toString("latin1");
};

export const extraerPlano = (buf: Buffer): string => aUtf8(buf).trim();

/* ---------- DOCX ---------- */

/** Lee una entrada de un ZIP (stored o deflate) con tope de tamaño. null si no está o no se puede. */
export const zipLeerEntrada = (b: Buffer, nombre: string, maxBytes = KB_DESCOMPRIMIDO_MAX): Buffer | null => {
  if (b.length < 22 || b.readUInt32LE(0) !== 0x04034b50) return null;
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
  for (let n = 0; n < total; n++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) return null;
    const metodo = b.readUInt16LE(p + 10);
    const comprimido = b.readUInt32LE(p + 20);
    const original = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    if (p + 46 + nameLen > b.length) return null;
    const name = b.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (name === nombre) {
      if (original > maxBytes) return null;
      if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) return null;
      const inicio = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      if (inicio + comprimido > b.length) return null;
      const datos = b.subarray(inicio, inicio + comprimido);
      try {
        if (metodo === 0) return Buffer.from(datos);
        if (metodo === 8) return zlib.inflateRawSync(datos, { maxOutputLength: maxBytes });
      } catch {
        return null;
      }
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
};

const decodificarEntidades = (s: string): string =>
  s
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (m, h) => {
      const c = parseInt(h, 16);
      return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : "";
    })
    .replace(/&#(\d{1,7});/g, (m, d) => {
      const c = Number(d);
      return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/**
 * Saca las etiquetas en una sola pasada (lineal). Un regex como /<[^>]*>/ es cuadrático con muchos
 * "<" sin ">" y un .docx chiquito podía colgar la API: un "<" sin cierre se descarta junto con el resto.
 */
export const sacarEtiquetas = (xml: string): string => {
  let out = "";
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      out += xml.slice(i);
      break;
    }
    out += xml.slice(i, lt);
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) break;
    i = gt + 1;
  }
  return out;
};

/** kb_extract_docx. */
export const extraerDocx = (buf: Buffer): string => {
  const xmlBuf = zipLeerEntrada(buf, "word/document.xml");
  if (!xmlBuf || xmlBuf.length === 0) return "";
  let xml = xmlBuf.toString("utf8");
  xml = xml.replace(/<w:tab\/>/g, "\t").replace(/<w:br\/>/g, "\n").replace(/<\/w:p>/g, "\n");
  let t = sacarEtiquetas(xml);
  t = decodificarEntidades(t);
  t = t.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n");
  return t.trim();
};

/* ---------- PDF (mejor esfuerzo) ---------- */

const pdfUnescape = (s: string): string =>
  s.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_m, c: string) => {
    switch (c) {
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "b":
        return "\x08";
      case "f":
        return "\x0C";
      case "(":
        return "(";
      case ")":
        return ")";
      case "\\":
        return "\\";
      default:
        return String.fromCharCode(parseInt(c, 8) & 0xff);
    }
  });

/** kb_pdf_text_from_content: texto de los operadores Tj y TJ. */
export const pdfTextoDeContenido = (content: string): string => {
  let text = "";
  for (const m of content.matchAll(/\(((?:\\.|[^()\\])*)\)\s*Tj/gs)) text += pdfUnescape(m[1]);
  for (const m of content.matchAll(/\[((?:\\.|[^[\]\\])*)\]\s*TJ/gs)) {
    for (const s of m[1].matchAll(/\(((?:\\.|[^()\\])*)\)/gs)) text += pdfUnescape(s[1]);
    text += " ";
  }
  return text;
};

const inflar = (raw: Buffer, presupuesto: { restante: number }): Buffer | null => {
  if (presupuesto.restante <= 0) return null;
  const opts = { maxOutputLength: Math.max(1, Math.min(presupuesto.restante, 8 * 1024 * 1024)) };
  for (const fn of [zlib.inflateSync, zlib.inflateRawSync]) {
    try {
      const out = fn(raw, opts);
      presupuesto.restante -= out.length;
      return out;
    } catch (e) {
      // Un stream que revienta el tope ya descomprimió hasta el tope: se cobra entero del presupuesto
      // (si no, miles de "bombas" chicas pasaban gratis). Un stream inválido cobra su tamaño.
      const tope = (e as { code?: string })?.code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError;
      presupuesto.restante -= tope ? opts.maxOutputLength : Math.max(raw.length, 1024);
      if (presupuesto.restante <= 0) return null;
    }
  }
  return null;
};

/** kb_extract_pdf. */
export const extraerPdf = (buf: Buffer): string => {
  const data = buf.toString("latin1");
  let out = "";
  let offset = 0;
  let count = 0;
  const presupuesto = { restante: KB_DESCOMPRIMIDO_MAX };
  while (count < 5000) {
    const s = data.indexOf("stream", offset);
    if (s < 0) break;
    count++;
    const e = data.indexOf("endstream", s);
    if (e < 0) break;
    let ini = s + 6;
    let fin = e;
    while (ini < fin && (data[ini] === "\r" || data[ini] === "\n")) ini++;
    while (fin > ini && (data[fin - 1] === "\r" || data[fin - 1] === "\n")) fin--;
    const raw = buf.subarray(ini, fin);
    const dec = inflar(raw, presupuesto);
    const content = dec && dec.length ? dec.toString("latin1") : raw.toString("latin1");
    out += pdfTextoDeContenido(content) + "\n";
    offset = e + 9;
    if (out.length > KB_TEXTO_MAX * 2) break;
  }
  out = out.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  // Los bytes salen como latin1; si forman UTF-8 válido se interpretan así (kb_to_utf8).
  out = aUtf8(Buffer.from(out, "latin1"));
  // Sanity: descartar si quedó mayormente "ruido" (PDF no extraíble).
  const limpio = out.replace(/[^\p{L}\p{N}\s.,;:()-]/gu, "");
  if (out !== "" && kbLen(limpio) < kbLen(out) * 0.5) return "";
  return out;
};

/* ---------- Entrada ---------- */

export type KbArchivoSubido = { originalname: string; size: number; buffer: Buffer };

/** kb_extract_text + las validaciones de conocimiento.php. Devuelve el nombre limpio y el texto. */
export const extraerTextoKb = (file: KbArchivoSubido | undefined | null): { nombre: string; texto: string } => {
  if (!file || !Buffer.isBuffer(file.buffer) || file.size === 0 || file.buffer.length === 0) {
    throw new KbError(ERROR_CODES.UDY_KB_INVALID, "Elegí un archivo para subir.");
  }
  if (file.size > KB_ARCHIVO_MAX_BYTES || file.buffer.length > KB_ARCHIVO_MAX_BYTES) {
    throw new KbError(ERROR_CODES.UDY_KB_TOO_LARGE, "El archivo supera los 12 MB.");
  }
  const nombre = limpiarNombre(file.originalname);
  const ext = extensionDe(file.originalname);
  let texto = "";
  if (["txt", "md", "csv", "log", "json", "text"].includes(ext)) {
    // Un binario con extensión de texto (ejecutable, imagen…) no se guarda.
    if (file.buffer.subarray(0, 8192).includes(0)) {
      throw new KbError(ERROR_CODES.UDY_KB_INVALID, "El archivo no parece ser de texto.");
    }
    texto = extraerPlano(file.buffer);
  } else if (ext === "docx") {
    texto = extraerDocx(file.buffer);
    if (texto === "") throw new KbError(ERROR_CODES.UDY_KB_NO_TEXT, "No se pudo leer el contenido del .docx.");
  } else if (ext === "pdf") {
    if (file.buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      throw new KbError(ERROR_CODES.UDY_KB_INVALID, "El archivo no parece ser un PDF válido.");
    }
    texto = extraerPdf(file.buffer);
    if (kbLen(texto) < 25) {
      throw new KbError(
        ERROR_CODES.UDY_KB_NO_TEXT,
        "No se pudo extraer texto del PDF (puede ser escaneado o solo imágenes). Pegá el texto en el cuadro o subilo como .docx o .txt.",
      );
    }
  } else {
    throw new KbError(ERROR_CODES.UDY_KB_INVALID, "Tipo de archivo no soportado. Soportados: txt, md, csv, json, docx, pdf.");
  }
  texto = recortar(limpiarTexto(texto)).trim();
  if (texto === "") throw new KbError(ERROR_CODES.UDY_KB_NO_TEXT, "No se pudo leer el archivo.");
  return { nombre, texto };
};

/** Texto libre de la base de conocimiento (kb_texto). */
export const parseKbTexto = (body: unknown): string => {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const t = typeof b.texto === "string" ? limpiarTexto(b.texto).trim() : "";
  if (kbLen(t) > KB_TEXTO_LIBRE_MAX) {
    throw new KbError(ERROR_CODES.UDY_KB_TOO_LARGE, `El texto es demasiado largo (máx. ${KB_TEXTO_LIBRE_MAX.toLocaleString("es-AR")} caracteres).`);
  }
  return t;
};

/* ---------- Contexto para el asistente ---------- */

/** Tope de caracteres de la base de conocimiento que se envían al asistente (AI_KB_MAX_CHARS). */
export const KB_CONTEXTO_MAX = 60000;

/** kb_build_context: texto libre + documentos, recortado. */
export const kbContexto = (textoLibre: string, archivos: Array<{ nombre: string; texto: string }>): string => {
  const partes: string[] = [];
  const t = String(textoLibre ?? "").trim();
  if (t !== "") partes.push(`### Contexto general del evento\n${t}`);
  for (const a of archivos) {
    const x = String(a.texto ?? "").trim();
    if (x !== "") partes.push(`### Documento: ${a.nombre}\n${x}`);
  }
  if (!partes.length) return "";
  const bloque = partes.join("\n\n");
  const chars = Array.from(bloque);
  if (chars.length > KB_CONTEXTO_MAX) {
    return `${chars.slice(0, KB_CONTEXTO_MAX).join("")}\n\n[...contenido recortado por longitud...]`;
  }
  return bloque;
};
