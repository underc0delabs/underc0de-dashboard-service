import { MAX_URL_LENGTH } from "./urlPolicy.js";

/**
 * Extrae los datos de la vista previa de un HTML (ya cortado a 1 MB). No ejecuta ni
 * interpreta nada: solo lee <meta> y <title> con expresiones acotadas y devuelve texto
 * plano (entidades decodificadas, sin etiquetas ni caracteres de control, recortado).
 */
export type PreviewMeta = {
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  siteName: string | null;
};

export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 300;
export const SITE_NAME_MAX = 100;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
  middot: "·",
  bull: "•",
  aacute: "á",
  eacute: "é",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  Aacute: "Á",
  Eacute: "É",
  Iacute: "Í",
  Oacute: "Ó",
  Uacute: "Ú",
  ntilde: "ñ",
  Ntilde: "Ñ",
  uuml: "ü",
  Uuml: "Ü",
  iexcl: "¡",
  iquest: "¿",
};

const safeCodePoint = (cp: number): string =>
  Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "";

export const decodeEntities = (s: string): string =>
  s.replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});?/g, (whole, ent: string) => {
    if (ent[0] === "#") {
      const cp = ent[1] === "x" || ent[1] === "X" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return safeCodePoint(cp);
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, ent) ? NAMED_ENTITIES[ent] : whole;
  });

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩]/g;

/** Texto plano de una línea: entidades decodificadas, sin etiquetas ni controles, recortado. */
export const cleanText = (raw: string | null | undefined, max: number): string | null => {
  if (!raw) return null;
  const text = decodeEntities(raw.replace(/<[^>]{0,2000}>/g, " "))
    .replace(/<[^>]{0,2000}>/g, " ")
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
};

const ATTR_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

export const parseAttributes = (tag: string): Record<string, string> => {
  const out: Record<string, string> = Object.create(null);
  for (const m of tag.matchAll(ATTR_RE)) {
    const name = m[1].toLowerCase();
    if (name in out) continue;
    out[name] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return out;
};

/** imageUrl solo si queda https absoluta (las relativas se resuelven contra la URL final). */
export const resolveImageUrl = (raw: string | null | undefined, baseUrl: string): string | null => {
  if (!raw) return null;
  const value = decodeEntities(raw).trim();
  if (!value || value.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(value, baseUrl);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
    return url.href.length <= MAX_URL_LENGTH ? url.href : null;
  } catch {
    return null;
  }
};

const MAX_TAG_LENGTH = 2000;
const MAX_META_TAGS = 500;
const TAG_NAME_RE = /\/?([a-zA-Z][a-zA-Z0-9-]{0,30})/y;

/**
 * Recorre el documento una sola vez, siempre hacia adelante (indexOf), para que un HTML
 * armado a propósito no dispare backtracking: lee <meta> y el primer <title>, salta
 * comentarios, <script> y <style>, y para en <body> o </head>.
 */
const scanHead = (html: string): { meta: Record<string, string>; title: string | null } => {
  const lower = html.toLowerCase();
  const meta: Record<string, string> = Object.create(null);
  let title: string | null = null;
  let metaCount = 0;
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end < 0) break;
      pos = end + 3;
      continue;
    }
    TAG_NAME_RE.lastIndex = lt + 1;
    const nameMatch = TAG_NAME_RE.exec(html);
    if (!nameMatch) {
      pos = lt + 1;
      continue;
    }
    const isClosing = html[lt + 1] === "/";
    const name = nameMatch[1].toLowerCase();
    const gt = html.indexOf(">", lt);
    if (gt < 0) break;
    pos = gt + 1;
    if (isClosing) {
      if (name === "head") break;
      continue;
    }
    if (name === "body") break;
    if (name === "script" || name === "style" || name === "noscript" || name === "template") {
      const end = lower.indexOf(`</${name}`, pos);
      if (end < 0) break;
      pos = end + 2;
      continue;
    }
    if (gt - lt > MAX_TAG_LENGTH) continue;
    if (name === "meta") {
      if (++metaCount > MAX_META_TAGS) break;
      const attrs = parseAttributes(html.slice(lt, gt + 1));
      const key = (attrs.property ?? attrs.name ?? "").trim().toLowerCase();
      if (key && attrs.content !== undefined && !(key in meta)) meta[key] = attrs.content;
    } else if (name === "title" && title === null) {
      const end = lower.indexOf("</title", pos);
      if (end < 0) break;
      title = html.slice(pos, Math.min(end, pos + 5000));
      pos = end + 2;
    }
  }
  return { meta, title };
};

export const extractPreviewMeta = (html: string, finalUrl: string): PreviewMeta => {
  const { meta, title: titleTag } = scanHead(html);

  const pick = (...keys: string[]) => keys.map((k) => meta[k]).find((v) => v && v.trim()) ?? null;

  return {
    title: cleanText(pick("og:title", "twitter:title") ?? titleTag, TITLE_MAX),
    description: cleanText(pick("og:description", "twitter:description", "description"), DESCRIPTION_MAX),
    imageUrl: resolveImageUrl(
      pick("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"),
      finalUrl,
    ),
    siteName: cleanText(pick("og:site_name", "application-name"), SITE_NAME_MAX),
  };
};
