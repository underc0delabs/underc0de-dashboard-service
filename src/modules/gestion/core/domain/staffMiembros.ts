import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { toId } from "./gestionInput.js";

/**
 * Vínculo staff ↔ cuenta de la app (Users) y sugerencias para los que no están vinculados.
 *
 * Las sugerencias se calculan al leer: mismo teléfono (últimos 8 dígitos), mismo email o mismo
 * nombre completo. El teléfono y el email de la cuenta nunca salen del servidor: la respuesta
 * solo dice el motivo y los datos mínimos de la cuenta (id, nombre, usuario, avatar).
 */

/** Datos mínimos de una cuenta de la app que ve el panel de staff. */
export type MiembroResumen = {
  id: number;
  nombre: string;
  username: string | null;
  avatar: string | null;
};

export type MotivoSugerencia = "telefono" | "email" | "nombre";

export type Sugerencia = MiembroResumen & { motivos: MotivoSugerencia[] };

/** Candidata para sugerencias (uso interno del servidor: trae teléfono y email). */
export type CandidataMiembro = {
  id: number;
  name: string | null;
  lastname: string | null;
  username: string | null;
  avatar: string | null;
  phone: string | null;
  email: string | null;
};

export type StaffParaSugerir = { id: number; nombreApellido: string; telefono: string | null; email: string | null };

export const MAX_SUGERENCIAS = 3;
export const BUSQUEDA_MIN = 2;
export const BUSQUEDA_MAX = 100;
export const BUSQUEDA_LIMITE = 20;

/** Palabras del nombre sin tildes, en minúscula y sin signos ("Santino Ruiz (Tino)" → santino ruiz tino). */
export const nameTokens = (s: unknown): string[] =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

export const nameKey = (s: unknown): string | null => {
  const t = nameTokens(s);
  return t.length >= 2 ? t.join(" ") : null;
};

/** Últimos 8 dígitos del teléfono (ignora prefijos +54 9, 0, 15…). null si es corto o de relleno. */
export const phoneKey = (s: unknown): string | null => {
  const d = String(s ?? "").replace(/\D/g, "");
  if (d.length < 8) return null;
  const k = d.slice(-8);
  return /^(\d)\1+$/.test(k) || k === "12345678" ? null : k;
};

export const emailKey = (s: unknown): string | null => {
  const e = String(s ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
};

export const fullName = (u: { name?: string | null; lastname?: string | null; username?: string | null }): string =>
  [u.name, u.lastname].map((x) => String(x ?? "").trim()).filter(Boolean).join(" ") || String(u.username ?? "").trim();

export const toResumen = (u: CandidataMiembro | (MiembroResumen & Record<string, unknown>)): MiembroResumen => {
  const anyU = u as any;
  return {
    id: Number(anyU.id),
    nombre: "nombre" in anyU && typeof anyU.nombre === "string" ? anyU.nombre : fullName(anyU),
    username: anyU.username ?? null,
    avatar: anyU.avatar ?? null,
  };
};

/**
 * Sugerencias para un integrante del staff entre las candidatas. Teléfono o email alcanzan solos;
 * por nombre solo si coincide completo. Orden: más motivos primero; a igualdad, la que comparte
 * más palabras del nombre.
 */
export const sugerir = (staff: StaffParaSugerir, candidatas: CandidataMiembro[]): Sugerencia[] => {
  const tel = phoneKey(staff.telefono);
  const mail = emailKey(staff.email);
  const nom = nameKey(staff.nombreApellido);
  const palabras = new Set(nameTokens(staff.nombreApellido));
  const out: Array<Sugerencia & { puntos: number }> = [];
  for (const c of candidatas) {
    const motivos: MotivoSugerencia[] = [];
    if (tel && phoneKey(c.phone) === tel) motivos.push("telefono");
    if (mail && emailKey(c.email) === mail) motivos.push("email");
    const tokens = nameTokens(fullName(c));
    if (nom && tokens.join(" ") === nom) motivos.push("nombre");
    if (!motivos.length) continue;
    const comunes = new Set(tokens.filter((t) => palabras.has(t))).size;
    out.push({ ...toResumen(c), motivos, puntos: motivos.length * 10 + comunes });
  }
  return out
    .sort((a, b) => b.puntos - a.puntos || a.id - b.id)
    .slice(0, MAX_SUGERENCIAS)
    .map(({ puntos, ...s }) => s);
};

const badInput = (msg: string) => new CodedError(ERROR_CODES.GES_INVALID_INPUT, msg, 400);

/** Body de PUT /gestion/usuarios/:id/staff: { esStaff: true | false }. */
export const parseEsStaff = (body: unknown): boolean => {
  const v = body && typeof body === "object" ? (body as { esStaff?: unknown }).esStaff : undefined;
  if (typeof v !== "boolean") throw badInput("Falta esStaff (true o false).");
  return v;
};

/** Integrante del staff sin cuenta vinculada (uso interno del servidor). */
export type StaffSinCuenta = { id: number; nombreApellido: string | null; telefono: string | null; email: string | null };

/**
 * Al marcar una cuenta como staff desde Usuarios: la persona del staff (todavía sin cuenta) que es
 * esa misma persona, para vincularla en vez de crear un duplicado. Primero por teléfono o email; si
 * no hay, por nombre completo. Solo si hay exactamente una: con dos o más no se adivina (null).
 */
export const staffParaCuenta = (cuenta: CandidataMiembro, staff: StaffSinCuenta[]): number | null => {
  const tel = phoneKey(cuenta.phone);
  const mail = emailKey(cuenta.email);
  const nom = nameKey(fullName(cuenta));
  const unico = (ids: number[]) => (ids.length === 1 ? ids[0] : null);
  const fuertes = staff.filter((s) => (tel && phoneKey(s.telefono) === tel) || (mail && emailKey(s.email) === mail));
  if (fuertes.length) return unico(fuertes.map((s) => s.id));
  return nom ? unico(staff.filter((s) => nameKey(s.nombreApellido) === nom).map((s) => s.id)) : null;
};

/** Body de PUT /gestion/staff/:id/miembro: { usuarioId: id | null }. null desvincula. */
export const parseVinculo = (body: unknown): number | null => {
  if (!body || typeof body !== "object" || !("usuarioId" in body)) {
    throw badInput("Falta el miembro (usuarioId; null para desvincular).");
  }
  const v = (body as { usuarioId: unknown }).usuarioId;
  if (v === null || v === "") return null;
  const id = toId(v);
  if (id === null) throw badInput("El miembro elegido no es válido.");
  return id;
};

/** Texto de búsqueda del selector de miembros, o null si es corto. */
export const parseBusqueda = (query: unknown): string | null => {
  const q = String((query as { q?: unknown } | null)?.q ?? "").trim();
  if (q.length < BUSQUEDA_MIN) return null;
  return q.slice(0, BUSQUEDA_MAX);
};
