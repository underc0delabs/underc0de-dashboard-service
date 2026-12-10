import { randomBytes } from "node:crypto";

/**
 * Armado del mensaje MIME para el relay SMTP (sin dependencias). Todo lo que va en una
 * cabecera pasa por assertSafeHeaderValue: un CR, LF o NUL en cualquier valor o dirección
 * corta el envío (inyección de cabeceras). Las cabeceras salen de una lista fija.
 *
 *  - multipart/alternative (texto + HTML), boundary aleatorio;
 *  - cuerpos en quoted-printable (líneas <= 76, un punto al inicio de línea va como =2E);
 *  - asunto y nombre visible en RFC 2047 (=?UTF-8?B?...?=) cuando no son ASCII simple;
 *  - Message-ID propio (<hex-u0app@dominio>), Date, baja de un clic (RFC 8058).
 */

export class MimeError extends Error {}

const CRLF = "\r\n";

/** CR, LF o NUL: nunca dentro de una cabecera ni de una dirección. */
const FORBIDDEN = /[\r\n\0]/;

export const assertSafeHeaderValue = (value: string, what: string): string => {
  if (typeof value !== "string" || FORBIDDEN.test(value)) throw new MimeError(`Valor inválido en ${what}`);
  return value;
};

/**
 * Dirección estricta: la misma forma "simple" que acepta el panel (sin comillas, comentarios,
 * grupos ni rutas), y además sin guion ni punto al inicio y sin "..". Se compara en minúsculas.
 */
const STRICT_ADDRESS = /^[a-z0-9_%+][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$/;

export const isStrictAddress = (value: string): boolean =>
  typeof value === "string" &&
  value.length <= 254 &&
  !FORBIDDEN.test(value) &&
  !value.startsWith("-") &&
  !value.includes("..") &&
  STRICT_ADDRESS.test(value.toLowerCase());

export const assertStrictAddress = (value: string, what: string): string => {
  if (!isStrictAddress(value)) throw new MimeError(`Dirección inválida en ${what}`);
  return value;
};

const isPlainAscii = (value: string) => /^[\x20-\x7e]*$/.test(value);

/** RFC 2047: palabras codificadas de hasta 75 caracteres, sin partir un carácter UTF-8. */
export const encodeWord = (value: string, force = false): string => {
  assertSafeHeaderValue(value, "texto de cabecera");
  if (!force && isPlainAscii(value) && !/=\?|\?=/.test(value) && value.length <= 900) return value;
  const words: string[] = [];
  let chunk = "";
  for (const ch of value) {
    // 45 bytes -> 60 de base64 + 12 de envoltorio = 72 (< 75).
    if (Buffer.byteLength(chunk + ch, "utf8") > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join(`${CRLF} `);
};

/** Nombre visible + dirección: "Nombre" <a@b> (o la palabra codificada si no es ASCII). */
export const formatAddress = (name: string | null, address: string, what: string): string => {
  assertStrictAddress(address, what);
  if (!name) return `<${address}>`;
  assertSafeHeaderValue(name, what);
  const display = isPlainAscii(name) && !/["\\]/.test(name) && !/=\?/.test(name) ? `"${name}"` : encodeWord(name, true);
  return `${display} <${address}>`;
};

/** Quoted-printable (RFC 2045) sobre UTF-8, líneas de hasta 76 y fin de línea CRLF. */
export const encodeQuotedPrintable = (input: string): string => {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const bytes = Buffer.from(line, "utf8");
    let current = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      const last = i === bytes.length - 1;
      let token: string;
      if (b === 0x2e && current === "") token = "=2E"; // punto al inicio de línea
      else if ((b === 0x20 || b === 0x09) && last) token = `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
      else if ((b >= 33 && b <= 126 && b !== 61) || b === 0x20 || b === 0x09) token = String.fromCharCode(b);
      else token = `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
      if (current.length + token.length > 75) {
        out.push(`${current}=`);
        current = token === "." ? "=2E" : token;
      } else {
        current += token;
      }
    }
    out.push(current);
  }
  return out.join(CRLF);
};

/** Fecha en formato RFC 5322 (zona +0000). */
export const rfc5322Date = (date: Date): string => date.toUTCString().replace(/GMT$/, "+0000");

/** Cabeceras extra permitidas (todo lo demás se rechaza). */
const EXTRA_HEADERS = new Set(["list-unsubscribe", "list-unsubscribe-post", "feedback-id"]);

export type MimeInput = {
  fromEmail: string;
  fromName: string | null;
  to: string;
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  /** Etiqueta del Message-ID (<hex-u0TAG@dominio>), para distinguir estos mails en el log del relay. */
  tag?: string;
  date?: Date;
  boundary?: string;
  messageId?: string;
};

export type BuiltMessage = { messageId: string; data: string };

const randomHex = (bytes: number) => randomBytes(bytes).toString("hex");

export const buildMimeMessage = (input: MimeInput): BuiltMessage => {
  const domain = assertStrictAddress(input.fromEmail, "From").split("@")[1].toLowerCase();
  assertStrictAddress(input.to, "To");
  if (input.replyTo) assertStrictAddress(input.replyTo, "Reply-To");
  const tag = input.tag ?? "app";
  if (!/^[a-z0-9]{1,16}$/.test(tag)) throw new MimeError("Etiqueta inválida");
  const messageId = input.messageId ?? `<${randomHex(16)}-u0${tag}@${domain}>`;
  if (!/^<[a-z0-9.-]{1,64}@[a-z0-9.-]{1,253}>$/i.test(messageId)) throw new MimeError("Message-ID inválido");
  const boundary = input.boundary ?? `u0app-${randomHex(16)}`;
  if (!/^[A-Za-z0-9-]{8,60}$/.test(boundary)) throw new MimeError("Boundary inválido");

  const extras: [string, string][] = [];
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    const key = name.toLowerCase();
    if (!EXTRA_HEADERS.has(key)) throw new MimeError(`Cabecera no permitida: ${name.replace(/[^\w-]/g, "?").slice(0, 40)}`);
    assertSafeHeaderValue(value, name);
    if (!isPlainAscii(value) || value.length > 900) throw new MimeError(`Valor inválido en ${name}`);
    if (key === "list-unsubscribe" && !/^<https:\/\/[^\s<>]+>$/.test(value)) throw new MimeError("List-Unsubscribe inválido");
    if (key === "list-unsubscribe-post" && value !== "List-Unsubscribe=One-Click") throw new MimeError("List-Unsubscribe-Post inválido");
    if (key === "feedback-id" && !/^[A-Za-z0-9:._-]{1,100}$/.test(value)) throw new MimeError("Feedback-ID inválido");
    const canonical = key === "list-unsubscribe" ? "List-Unsubscribe" : key === "list-unsubscribe-post" ? "List-Unsubscribe-Post" : "Feedback-ID";
    if (extras.some(([n]) => n === canonical)) throw new MimeError(`Cabecera repetida: ${canonical}`);
    extras.push([canonical, value]);
  }
  // Baja de un clic: las dos cabeceras van juntas o ninguna.
  const hasLu = extras.some(([n]) => n === "List-Unsubscribe");
  const hasLup = extras.some(([n]) => n === "List-Unsubscribe-Post");
  if (hasLup && !hasLu) throw new MimeError("List-Unsubscribe-Post sin List-Unsubscribe");

  const headers: [string, string][] = [
    ["From", formatAddress(input.fromName, input.fromEmail, "From")],
    ["To", `<${input.to}>`],
    ...(input.replyTo ? ([["Reply-To", `<${input.replyTo}>`]] as [string, string][]) : []),
    ["Subject", encodeWord(input.subject)],
    ["Date", rfc5322Date(input.date ?? new Date())],
    ["Message-ID", messageId],
    ["MIME-Version", "1.0"],
    ["Content-Type", `multipart/alternative; boundary="${boundary}"`],
    ...extras,
  ];
  for (const [name, value] of headers) {
    // encodeWord dobla líneas con CRLF + espacio: es lo único permitido.
    if (/[\r\n\0]/.test(value.replace(/\r\n /g, ""))) throw new MimeError(`Valor inválido en ${name}`);
  }

  const part = (type: string, body: string) =>
    [
      `--${boundary}`,
      `Content-Type: ${type}; charset=UTF-8`,
      "Content-Transfer-Encoding: quoted-printable",
      "",
      encodeQuotedPrintable(body),
    ].join(CRLF);

  const data = [
    ...headers.map(([n, v]) => `${n}: ${v}`),
    "",
    part("text/plain", input.text),
    part("text/html", input.html),
    `--${boundary}--`,
    "",
  ].join(CRLF);

  return { messageId, data };
};
