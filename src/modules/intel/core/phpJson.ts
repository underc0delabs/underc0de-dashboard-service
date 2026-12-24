/**
 * json_encode() de PHP, byte a byte, para lo que hay que hashear igual que el sistema viejo
 * (huellas de las propuestas de cambios importadas de MySQL). Diferencias con JSON.stringify:
 *   - "/" sale como "\/" (salvo unescapedSlashes);
 *   - sin JSON_UNESCAPED_UNICODE, todo lo que no es ASCII sale como \uXXXX (minúsculas);
 *   - con JSON_UNESCAPED_UNICODE, U+2028 y U+2029 igual salen escapados (PHP ≥ 7.1);
 *   - un objeto vacío sale como "[]" (en PHP, json_decode(..., true) de {} es un array vacío).
 * Floats: PHP escribe "1.0" para 1.0; en JS no se distingue de 1. Las huellas no usan floats.
 */
export type PhpJsonOpciones = { unescapedUnicode?: boolean; unescapedSlashes?: boolean };

const hex4 = (n: number): string => n.toString(16).padStart(4, "0");

const cadena = (s: string, o: PhpJsonOpciones): string => {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const ch = s[i];
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "/") out += o.unescapedSlashes ? "/" : "\\/";
    else if (c === 0x08) out += "\\b";
    else if (c === 0x0c) out += "\\f";
    else if (c === 0x0a) out += "\\n";
    else if (c === 0x0d) out += "\\r";
    else if (c === 0x09) out += "\\t";
    else if (c < 0x20) out += `\\u${hex4(c)}`;
    else if (c < 0x80) out += ch;
    else if (!o.unescapedUnicode) out += `\\u${hex4(c)}`; // unidades UTF-16, como PHP (pares sustitutos incluidos)
    else if (c === 0x2028 || c === 0x2029) out += `\\u${hex4(c)}`;
    else out += ch;
  }
  return `${out}"`;
};

export const phpJsonEncode = (v: unknown, o: PhpJsonOpciones = {}): string => {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "0";
    return Number.isInteger(v) ? String(v) : String(v);
  }
  if (typeof v === "string") return cadena(v, o);
  if (v instanceof Date) return cadena(v.toISOString(), o);
  if (Array.isArray(v)) return `[${v.map((x) => phpJsonEncode(x, o)).join(",")}]`;
  if (typeof v === "object") {
    const entradas = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
    if (entradas.length === 0) return "[]";
    return `{${entradas.map(([k, x]) => `${cadena(k, o)}:${phpJsonEncode(x, o)}`).join(",")}}`;
  }
  return "null";
};

/** trim() de PHP: solo " \t\n\r\0\x0B" (String.prototype.trim recorta más espacios Unicode). */
export const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, "");
