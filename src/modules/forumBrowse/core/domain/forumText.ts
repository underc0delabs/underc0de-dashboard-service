/**
 * Texto del foro SMF a texto plano.
 *
 * SMF guarda asunto y cuerpo con htmlspecialchars (entidades) y BBCode; los saltos
 * de línea son <br>. La app muestra todo como TEXTO: acá se quitan etiquetas BBCode
 * y HTML y se decodifican las entidades UNA sola vez. Lo que el usuario escribió
 * como "<script>" sale como esos caracteres, nunca como marcado.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  laquo: "«",
  raquo: "»",
  iexcl: "¡",
  iquest: "¿",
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
  hellip: "…",
  mdash: "—",
  ndash: "–",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  deg: "°",
  middot: "·",
  bull: "•",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

/** Controles C0/C1, marcas bidi y de ancho cero (salvo \n y \t). */
const UNSAFE_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/** Marcadores internos (uso privado). Los que traiga el usuario se borran al empezar. */
const PRIVATE_MARKERS = /[\uE000-\uE003]/g;
const PROTECT_START = "\uE000";
const PROTECT_END = "\uE001";

const codePoint = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return "";
  return String.fromCodePoint(n);
};

/** Decodifica entidades HTML en una sola pasada (sin doble decodificación). */
export const decodeEntities = (input: string): string =>
  input.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z]{2,8});/g, (whole, ent: string) => {
    if (ent[0] === "#") {
      const hex = ent[1] === "x" || ent[1] === "X";
      return codePoint(hex ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10));
    }
    return NAMED_ENTITIES[ent] ?? whole;
  });

/** Etiquetas BBCode de SMF (y de mods comunes) que se quitan. Lo demás entre [] queda como texto. */
const KNOWN_TAGS = [
  "abbr", "acronym", "anchor", "attach", "b", "bdo", "black", "blue", "br", "center", "color",
  "email", "flash", "font", "ftp", "glow", "green", "hr", "html", "i", "img", "iurl", "justify",
  "left", "li", "list", "ltr", "me", "media", "member", "move", "nobbc", "o", "ol", "pre", "red",
  "right", "rtl", "s", "shadow", "size", "spoiler", "sub", "sup", "table", "td", "th", "time", "tr",
  "tt", "u", "ul", "url", "white", "youtube", "video", "highlight", "hide", "quote", "code", "php",
];
const TAG_RE = new RegExp(`\\[\\/?(?:${KNOWN_TAGS.join("|")})(?:[= ][^\\]\\n]{0,500})?\\]`, "gi");

/** Dirección http(s) sin espacios ni comillas (todavía con entidades, como la guarda SMF). */
const isHttpUrl = (raw: string): boolean => /^https?:\/\/[^\s"'<>[\]]+$/i.test(raw.trim());

/** Quita etiquetas HTML reales que traiga el cuerpo crudo (<br>, restos de [html]). */
const stripRawHtml = (input: string): string =>
  input
    .replace(/<br\s{0,20}\/?>/gi, "\n")
    .replace(/<\/?(?:p|div|li|tr)\b[^<>]{0,300}>/gi, "\n")
    .replace(/<[^<>]{0,300}>/g, "");

/**
 * Reemplaza pares [tag]…[/tag] en tiempo lineal. Una regex con [\s\S]*? y muchas
 * aperturas sin cierre recorre el texto una vez por apertura (O(n²)): un mensaje
 * armado a propósito podría colgar el servidor. Acá, si un tipo de cierre no aparece
 * más adelante, no se vuelve a buscar.
 */
export const replacePairs = (
  input: string,
  open: RegExp,
  closeTag: (m: RegExpExecArray) => string,
  fn: (m: RegExpExecArray, inner: string) => string,
): string => {
  const re = new RegExp(open.source, open.flags.includes("g") ? open.flags : `${open.flags}g`);
  const missing = new Set<string>();
  let out = "";
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input))) {
    if (m[0] === "") {
      re.lastIndex += 1;
      continue;
    }
    const tag = closeTag(m).toLowerCase();
    if (missing.has(tag)) continue;
    const close = new RegExp(`\\[\\/${tag}\\]`, "gi");
    close.lastIndex = re.lastIndex;
    const c = close.exec(input);
    if (!c) {
      missing.add(tag);
      continue;
    }
    out += input.slice(pos, m.index) + fn(m, input.slice(re.lastIndex, c.index));
    pos = close.lastIndex;
    re.lastIndex = pos;
  }
  return out + input.slice(pos);
};

/** [url], [iurl], [email], [img]: texto visible y, si es http(s), la dirección entre paréntesis. */
const flattenLinks = (input: string): string => {
  let s = replacePairs(
    input,
    /\[(url|iurl)=("?)([^\]\n"]{1,500})\2\]/gi,
    (m) => m[1],
    (m, text) => {
      const label = text.trim();
      const url = m[3].trim();
      if (!isHttpUrl(url)) return label;
      if (!label || label === url) return url;
      return `${label} (${url})`;
    },
  );
  s = replacePairs(s, /\[(url|iurl)\]/gi, (m) => m[1], (_m, href) => href.trim());
  s = replacePairs(s, /\[email(?:=[^\]\n]{0,300})?\]/gi, () => "email", (_m, inner) => inner);
  s = replacePairs(s, /\[img(?:[= ][^\]\n]{0,500})?\]/gi, () => "img", () => "[imagen]");
  s = replacePairs(s, /\[attach(?:[= ][^\]\n]{0,500})?\]/gi, () => "attach", () => "[adjunto]");
  return replacePairs(
    s,
    /\[(youtube|video|media|flash)(?:[= ][^\]\n]{0,500})?\]/gi,
    (m) => m[1],
    () => "[video]",
  );
};

const flattenLists = (input: string): string =>
  input.replace(/\[\*\]/g, "\n• ").replace(/\[li\]/gi, "\n• ").replace(/\[\/li\]/gi, "");

/** Formato simple (sin citas ni código): links, listas, etiquetas fuera, HTML fuera. */
const flattenInline = (input: string): string =>
  stripRawHtml(flattenLists(flattenLinks(input)).replace(TAG_RE, ""));

/** Decodifica entidades y limpia caracteres peligrosos. Se aplica UNA vez a cada texto. */
const finishText = (input: string): string =>
  decodeEntities(input)
    .replace(/\r\n?/g, "\n")
    .replace(UNSAFE_CHARS, "")
    .replace(/\u00A0/g, " ");

// Sin regex con "+$": con miles de espacios seguidos serían cuadráticas.
const tidyLines = (input: string): string =>
  input
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const trimNewlines = (input: string): string => {
  let start = 0;
  let end = input.length;
  while (start < end && input[start] === "\n") start += 1;
  while (end > start && input[end - 1] === "\n") end -= 1;
  return input.slice(start, end);
};

/** Quita espacios y <br> del final (sin regex anclada al final). */
const trimTrailingBreaks = (input: string): string => {
  let s = input;
  for (;;) {
    const trimmed = s.trimEnd();
    if (trimmed.endsWith(">")) {
      const lt = trimmed.lastIndexOf("<");
      if (lt !== -1 && /^<br\s{0,20}\/?>$/i.test(trimmed.slice(lt))) {
        s = trimmed.slice(0, lt);
        continue;
      }
    }
    return trimmed;
  }
};

/** Atributo author= de [quote ...] (con o sin comillas). */
const quoteAuthor = (attrs: string): string | null => {
  const m =
    /author=(?:"([^"]{1,80})"|&quot;(.{1,80}?)&quot;|([^\s\]]{1,80}?)(?=\s+(?:link|date)=|$))/i.exec(
      attrs.trim(),
    );
  const raw = m ? m[1] ?? m[2] ?? m[3] ?? "" : "";
  const name = finishText(raw).replace(/[[\]\n]/g, "").trim();
  return name || null;
};

/** Convierte lo que no está protegido y reemplaza los bloques de código. */
const finalize = (input: string, codes: string[]): string =>
  input
    .split(/(\uE000[\s\S]*?\uE001)/g)
    .map((part) =>
      part.startsWith(PROTECT_START)
        ? part.slice(1, -1)
        : finishText(part).replace(/\uE002(\d{1,6})\uE003/g, (_m, n: string) => codes[Number(n)] ?? ""),
    )
    .join("")
    .replace(PRIVATE_MARKERS, "");

const MAX_QUOTE_DEPTH = 6;
const QUOTE_OPEN = /\[quote(\s[^\]\n]{0,500}|=[^\]\n]{0,500})?\]/i;

/** Renderiza [quote] (anidados) como líneas "> ". Las citas salen ya convertidas y protegidas. */
const renderQuotes = (input: string, codes: string[], depth = 0): string => {
  let out = "";
  let rest = input;
  for (;;) {
    const m = QUOTE_OPEN.exec(rest);
    if (!m) {
      out += flattenInline(rest);
      break;
    }
    out += flattenInline(rest.slice(0, m.index));
    const afterOpen = rest.slice(m.index + m[0].length);
    // Cierre que le corresponde, respetando anidamiento.
    const tagRe = /\[(\/?)quote(?:\s[^\]\n]{0,500}|=[^\]\n]{0,500})?\]/gi;
    let level = 1;
    let end = -1;
    let endLen = 0;
    let t: RegExpExecArray | null;
    while ((t = tagRe.exec(afterOpen))) {
      level += t[1] ? -1 : 1;
      if (level === 0) {
        end = t.index;
        endLen = t[0].length;
        break;
      }
    }
    const inner = end === -1 ? afterOpen : afterOpen.slice(0, end);
    rest = end === -1 ? "" : afterOpen.slice(end + endLen);
    const author = quoteAuthor((m[1] ?? "").replace(/^=/, "author="));
    const body =
      depth >= MAX_QUOTE_DEPTH
        ? flattenInline(inner)
        : renderQuotes(inner, codes, depth + 1);
    const lines = tidyLines(finalize(body, codes));
    const quoted = [author ? `${author} escribió:` : null, ...(lines ? lines.split("\n") : [])]
      .filter((l): l is string => l !== null)
      .map((l) => (l ? `> ${l}` : ">"))
      .join("\n");
    // Sin renglones vacíos pegados a la cita (SMF suele dejar un <br /> antes y después).
    out = trimTrailingBreaks(out);
    rest = rest.replace(/[ \t]{0,50}(?:\r?\n|<br\s{0,20}\/?>)/iy, "");
    out += `\n${PROTECT_START}${quoted}${PROTECT_END}\n`;
  }
  return out;
};

/**
 * Cuerpo de un mensaje como texto plano: sin BBCode ni HTML, con saltos de línea,
 * citas como líneas "> " y bloques de código como texto tal cual.
 */
export const bbcodeToPlainText = (raw: unknown, maxLength = 60_000): string => {
  if (typeof raw !== "string" || raw === "") return "";
  const input = raw.slice(0, maxLength * 2).replace(PRIVATE_MARKERS, "");
  const codes: string[] = [];
  // [code]/[php]/[nobbc]: su contenido no se interpreta como BBCode.
  const withPlaceholders = replacePairs(
    input,
    /\[(code|php|nobbc)(?:[= ][^\]\n]{0,200})?\]/gi,
    (m) => m[1],
    (m, body) => {
      const text = trimNewlines(finishText(stripRawHtml(body)));
      codes.push(text);
      const ph = `\uE002${codes.length - 1}\uE003`;
      return m[1].toLowerCase() === "nobbc" ? ph : `\n${ph}\n`;
    },
  );
  const text = tidyLines(finalize(renderQuotes(withPlaceholders, codes), codes));
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
};

/** Texto de una línea (asuntos, nombres de sección, autores). Quita también HTML y BBCode. */
export const plainInline = (raw: unknown, maxLength = 500): string => {
  if (raw == null) return "";
  const input = String(raw).slice(0, maxLength * 4).replace(PRIVATE_MARKERS, "");
  const text = finishText(stripRawHtml(input).replace(TAG_RE, ""))
    .replace(/\s+/g, " ")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
};

/** Minúsculas sin acentos, carácter por carácter (mismo largo en code units que el original). */
export const foldForMatch = (text: string): string => {
  let out = "";
  for (const ch of text) {
    const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    out += base.length === ch.length ? base : ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
  }
  return out;
};

/**
 * Fragmento de ~200 caracteres alrededor de la primera coincidencia de alguno de los
 * términos (sin las líneas citadas). Sin coincidencia: el comienzo del texto.
 */
export const buildSnippet = (rawBody: unknown, terms: string[], size = 200): string => {
  const raw = typeof rawBody === "string" ? dropMedia(rawBody.slice(0, 40_000)) : "";
  const flat = shortenUrls(
    bbcodeToPlainText(raw, 20_000)
      .split("\n")
      .filter((line) => !line.startsWith(">"))
      .join(" "),
  )
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return "";
  if (flat.length <= size) return flat;
  const folded = foldForMatch(flat);
  let idx = -1;
  for (const term of terms) {
    const t = foldForMatch(term);
    if (!t) continue;
    const i = folded.indexOf(t);
    if (i !== -1 && (idx === -1 || i < idx)) idx = i;
  }
  let start = idx <= 0 ? 0 : Math.max(0, idx - Math.floor(size / 3));
  if (start > 0) {
    const space = flat.indexOf(" ", start);
    if (space !== -1 && space < idx) start = space + 1;
  }
  let end = Math.min(flat.length, start + size);
  if (end < flat.length) {
    const space = flat.lastIndexOf(" ", end);
    if (space > start + size / 2) end = space;
  }
  return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
};

/** Tope del BBCode crudo que se manda a la app. */
export const BBC_MAX_LENGTH = 60_000;

/** Quita controles, marcas bidi/ancho cero y caracteres de uso privado (sin tocar entidades). */
export const stripUnsafeChars = (raw: unknown): string =>
  raw == null ? "" : String(raw).replace(UNSAFE_CHARS, "").replace(PRIVATE_MARKERS, "");

/**
 * Cuerpo SMF tal como lo guarda el foro (BBCode con htmlspecialchars y <br />), para
 * el renderer de la app. Defensa extra: sin controles ni bidi, con tope de largo, y
 * cualquier "<" que no sea un <br> pasa a &lt; (el foro nunca guarda otro HTML; si
 * aparece, llega como texto y no como marcado).
 */
export const sanitizeBbc = (raw: unknown, maxLength = BBC_MAX_LENGTH): string => {
  if (typeof raw !== "string" || raw === "") return "";
  let s = raw.slice(0, maxLength);
  // No cortar un par sustituto a la mitad.
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
  return stripUnsafeChars(s)
    .replace(/\r\n?/g, "\n")
    .replace(/<(?!br\s{0,20}\/?>)/gi, "&lt;");
};

/** Dirección larga → solo el dominio (en fragmentos). */
const MAX_SNIPPET_URL = 40;
const shortenUrls = (text: string): string =>
  text.replace(/\bhttps?:\/\/[^\s<>"'()[\]]{1,2000}/gi, (url) => {
    if (url.length <= MAX_SNIPPET_URL) return url;
    const host = /^https?:\/\/(?:[^@/?#\s]*@)?([^/?#:\s]{1,253})/i.exec(url)?.[1] ?? "";
    return host.replace(/^www\./i, "");
  });

/**
 * Para fragmentos: sin imágenes, adjuntos ni videos embebidos (ni sus marcadores
 * "[imagen]"/"[adjunto]"/"[video]"). Trabaja sobre el BBCode crudo.
 */
const dropMedia = (raw: string): string => {
  let s = replacePairs(raw, /\[img(?:[= ][^\]\n]{0,500})?\]/gi, () => "img", () => " ");
  s = replacePairs(s, /\[attach(?:[= ][^\]\n]{0,500})?\]/gi, () => "attach", () => " ");
  s = replacePairs(
    s,
    /\[(youtube|video|media|flash)(?:[= ][^\]\n]{0,500})?\]/gi,
    (m) => m[1],
    () => " ",
  );
  return s;
};
