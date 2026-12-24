import { createHash } from "node:crypto";
import { esFecha } from "./fechas.js";

/**
 * Subconjunto de JSON Schema que usan las herramientas MCP y los agentes (igual que
 * intel_validar() del PHP): object con properties de tipo string|integer|number|boolean|array,
 * enum, minLength, maxLength, minimum, maximum, pattern, format: date, items.maxLength,
 * maxItems; required; additionalProperties: false.
 */
export type PropSchema = {
  type?: "string" | "integer" | "number" | "boolean" | "array";
  enum?: readonly (string | number | boolean)[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  format?: "date";
  description?: string;
  items?: { type?: "string"; maxLength?: number };
  maxItems?: number;
};
export type ObjectSchema = {
  type: "object";
  properties: Record<string, PropSchema>;
  required?: readonly string[];
  additionalProperties?: false;
};

/** Largo en caracteres (code points), como mb_strlen. */
export const mbLen = (s: string): number => Array.from(s).length;
export const mbSub = (s: string, start: number, len?: number): string =>
  Array.from(s)
    .slice(start, len === undefined ? undefined : start + len)
    .join("");

export const esObjetoPlano = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Devuelve [datos normalizados, errores]. */
export const validar = (datos: Record<string, unknown>, esquema: ObjectSchema): [Record<string, any>, string[]] => {
  const errores: string[] = [];
  const props = esquema.properties ?? {};
  const salida: Record<string, any> = {};

  for (const k of Object.keys(datos)) {
    if (!Object.prototype.hasOwnProperty.call(props, k)) errores.push(`Campo no permitido: ${k}`);
  }
  for (const req of esquema.required ?? []) {
    const v = datos[req];
    if (!Object.prototype.hasOwnProperty.call(datos, req) || v === null || v === "") {
      errores.push(`Falta el campo obligatorio: ${req}`);
    }
  }
  for (const [k, p] of Object.entries(props)) {
    if (!Object.prototype.hasOwnProperty.call(datos, k) || datos[k] === null || datos[k] === undefined) continue;
    let v: any = datos[k];
    let tipoOk = true;
    switch (p.type ?? "string") {
      case "integer":
        if (typeof v === "string" && /^-?\d{1,10}$/.test(v)) v = parseInt(v, 10);
        if (typeof v !== "number" || !Number.isSafeInteger(v)) {
          errores.push(`${k} debe ser un entero`);
          tipoOk = false;
          break;
        }
        if (p.minimum !== undefined && v < p.minimum) errores.push(`${k} debe ser ≥ ${p.minimum}`);
        if (p.maximum !== undefined && v > p.maximum) errores.push(`${k} debe ser ≤ ${p.maximum}`);
        break;
      case "number":
        if (typeof v !== "number" || !Number.isFinite(v)) {
          errores.push(`${k} debe ser un número`);
          tipoOk = false;
        }
        break;
      case "boolean":
        if (typeof v !== "boolean") {
          errores.push(`${k} debe ser true o false`);
          tipoOk = false;
        }
        break;
      case "array": {
        if (!Array.isArray(v)) {
          errores.push(`${k} debe ser una lista`);
          tipoOk = false;
          break;
        }
        const max = p.items?.maxLength ?? 300;
        if (v.some((item: unknown) => typeof item !== "string" || mbLen(item) > max)) {
          errores.push(`${k} contiene un elemento inválido`);
          tipoOk = false;
          break;
        }
        if (p.maxItems !== undefined && v.length > p.maxItems) errores.push(`${k} admite hasta ${p.maxItems} elementos`);
        break;
      }
      default: {
        if (typeof v !== "string") {
          errores.push(`${k} debe ser texto`);
          tipoOk = false;
          break;
        }
        v = v.trim();
        if (p.maxLength !== undefined && mbLen(v) > p.maxLength) errores.push(`${k} admite hasta ${p.maxLength} caracteres`);
        if (p.minLength !== undefined && mbLen(v) < p.minLength) errores.push(`${k} necesita al menos ${p.minLength} caracteres`);
        if (p.pattern !== undefined && !new RegExp(p.pattern, "u").test(v)) {
          errores.push(`${k} tiene un formato inválido`);
        } else if (p.format === "date" && !esFecha(v)) {
          errores.push(`${k} no es una fecha válida (YYYY-MM-DD)`);
        }
      }
    }
    if (!tipoOk) continue;
    if (p.enum && !p.enum.includes(v)) errores.push(`${k} debe ser uno de: ${p.enum.join(", ")}`);
    salida[k] = v;
  }
  return [salida, errores];
};

/** Huella para deduplicar: minúsculas, espacios simples. Igual que intel_huella(). */
export const huella = (...partes: string[]): string =>
  createHash("sha256")
    .update(partes.map((p) => p.replace(/\s+/gu, " ").trim().toLowerCase()).join("|"))
    .digest("hex");

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
