/**
 * BBCode peligroso en textos que se publican en el foro (borradores, ediciones de temas, descripciones).
 * Los textos los escriben agentes que leen contenido del foro y de la web (inyección de prompts):
 * si el MCP del foro publica con una cuenta que puede usar [html], un payload pasaría a XSS guardado.
 * Se rechaza siempre, aunque un humano apruebe después.
 */
const ETIQUETAS_PROHIBIDAS = ["html", "iframe", "embed", "flash", "object", "script", "style", "php", "ftp", "font", "move", "glow", "shadow"];

const RE_ETIQUETA = new RegExp(`\\[\\s*\\/?\\s*(${ETIQUETAS_PROHIBIDAS.join("|")})\\b[^\\]]*\\]`, "gi");
/** [url=...], [url]...[/url], [iurl], [img], [email]: el destino tiene que ser http(s) o mailto en [email]. */
const RE_URL_ATTR = /\[\s*(url|iurl|img)\s*=\s*("?)([^\]"]*)\2\s*\]/gi;
const RE_URL_CUERPO = /\[\s*(url|iurl|img)(?:\s[^\]]*)?\]([\s\S]*?)\[\s*\/\s*\1\s*\]/gi;

const esquemaPermitido = (u: string): boolean => {
  // Se quitan controles y espacios que los navegadores ignoran ("java\tscript:").
  const limpio = u.replace(/[\u0000-\u0020\u007f-\u009f]/g, "").replace(/&#?\w+;?/g, "x");
  if (!/^[a-z][a-z0-9+.-]*:/i.test(limpio)) return true; // relativa o //host (SMF le antepone http://)
  return /^https?:/i.test(limpio);
};

/** Problemas de seguridad del BBCode. Lista vacía = sin problemas. */
export const bbcodePeligroso = (texto: unknown): string[] => {
  const s = String(texto ?? "");
  const p = new Set<string>();
  for (const m of s.matchAll(RE_ETIQUETA)) p.add(`No se permite la etiqueta [${m[1].toLowerCase()}].`);
  for (const m of s.matchAll(RE_URL_ATTR)) {
    if (!esquemaPermitido(m[3])) p.add(`Enlace con un esquema no permitido en [${m[1].toLowerCase()}] (solo http/https).`);
  }
  for (const m of s.matchAll(RE_URL_CUERPO)) {
    if (/^\s*$/.test(m[2])) continue;
    if (!/\[/.test(m[2]) && !esquemaPermitido(m[2].trim())) p.add(`Enlace con un esquema no permitido en [${m[1].toLowerCase()}] (solo http/https).`);
  }
  return [...p];
};
