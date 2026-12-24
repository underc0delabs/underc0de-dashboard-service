import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { IntelError } from "../../core/errores.js";
import type { IntelActor } from "../auditoria.js";

/**
 * Contrato de una sección de Intelligence (antes intel/vistas/<seccion>.php).
 *
 *   GET  /api/v1/gestion/intel/s/:seccion?<query>        → cargar(ctx): datos que necesita la vista
 *   POST /api/v1/gestion/intel/s/:seccion/:accion {body}  → acciones[accion](ctx): { mensaje, ... }
 *
 * La vista (HTML/Alpine del panel) solo dibuja: todo dato y toda regla vive acá.
 * `query` y `body` vienen del pedido: validar SIEMPRE cada campo que se use (lista cerrada,
 * nunca pasar el body entero a una función de datos).
 */
export type SeccionCtx = {
  query: Record<string, unknown>;
  body: Record<string, unknown>;
  /** Admin del panel que hace el pedido (id de AdminUsers + usuario o email). */
  actor: IntelActor;
};

export type ResultadoAccion = { mensaje: string; tipo?: "ok" | "error" } & Record<string, unknown>;

export type IntelSeccion = {
  cargar: (ctx: SeccionCtx) => Promise<unknown>;
  acciones?: Record<string, (ctx: SeccionCtx) => Promise<ResultadoAccion>>;
};

/* ---------- Helpers para validar lo que llega del panel ---------- */

export const rechazo = (mensaje: string, status = 400) => new IntelError(mensaje, status);
export const noExiste = (mensaje = "No existe.") => new IntelError(mensaje, 404, ERROR_CODES.INT_NOT_FOUND);
export const conflicto = (mensaje: string) => new IntelError(mensaje, 409, ERROR_CODES.INT_CONFLICT);

/** Entero positivo de query/body (o null). */
export const idDe = (v: unknown): number | null => {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  const n = Number(s);
  return n <= 2147483647 ? n : null;
};

/** Texto de query/body, recortado (o '' si no es string). */
export const textoDe = (v: unknown, max = 500): string => (typeof v === "string" ? Array.from(v.trim()).slice(0, max).join("") : "");

/** Valor de una lista cerrada (o el valor por defecto). */
export const unoDe = <T extends string>(v: unknown, opciones: readonly T[], def: T): T =>
  typeof v === "string" && (opciones as readonly string[]).includes(v) ? (v as T) : def;

/** ?pag= → 1..max. */
export const paginaDe = (v: unknown, max = 4000): number => {
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : "1";
  return /^\d{1,6}$/.test(s) ? Math.max(1, Math.min(max, Number(s))) : 1;
};
