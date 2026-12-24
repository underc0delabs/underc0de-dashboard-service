/**
 * Importación del backoffice de Underc0de Day (PHP, MySQL ucday_sistema) a underc0de.net.
 * Re-ejecutable: se corre ahora y otra vez en el corte (cada fila guarda su id viejo en legacy_id).
 *
 * Parte pura: qué hacer con cada usuario y cómo se convierte cada fila. La aplica
 * infrastructure/legacyImporter.ts en una transacción.
 */
import { toBcryptjsHash } from "../../gestion/core/legacyImport.js";
import { columnasDe, type Entidad } from "./domain/entidades.js";
import { normalizarCampo, parseBool } from "./domain/valores.js";

export { toBcryptjsHash };

export type LegacyUsuarioUd = {
  id: number | string;
  nombre: string;
  email: string;
  password_hash: string;
  activo: number | string | boolean;
  creado_en?: string | null;
};

export type ExistingAdminUd = {
  id: number;
  email: string;
  rol: string;
  status: boolean;
  accesoUcday: boolean;
  ucdayLegacyId: number | null;
};

export type UdUserAction =
  | { kind: "create"; legacy: LegacyUsuarioUd; email: string; status: boolean; passwordHash: string }
  | {
      kind: "update";
      legacy: LegacyUsuarioUd;
      adminId: number;
      /** La cuenta ya existía con otro rol: lo conserva (y su contraseña), solo gana accesoUcday. */
      merged: boolean;
      changes: { ucdayLegacyId?: number; accesoUcday?: boolean; status?: boolean; password?: string };
    }
  | { kind: "skip"; legacy: LegacyUsuarioUd; reason: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isActive = (v: unknown) => v === true || v === 1 || v === "1";

/**
 * 1. Ya importado (ucdayLegacyId): si es cuenta UcDay, se desactiva si en el viejo está inactivo
 *    (nunca se reactiva desde acá) y, con syncPasswords, se copia la contraseña del viejo.
 *    Una cuenta de otro rol conserva todo; solo se asegura accesoUcday (salvo Admin, que ya entra).
 * 2. Mismo email que una cuenta del panel → se vincula. Admin: solo el vínculo. Otro rol: conserva
 *    su rol y contraseña y recibe accesoUcday (si en el viejo estaba activo).
 * 3. Si no → cuenta nueva con rol UcDay, el mismo email y el mismo hash bcrypt ($2y$ → $2b$).
 */
export const planUsuariosUd = (
  usuarios: LegacyUsuarioUd[],
  existing: ExistingAdminUd[],
  opts: { syncPasswords?: boolean } = {},
): UdUserAction[] => {
  const out: UdUserAction[] = [];
  const usados = new Set<number>();
  const emailsNuevos = new Set<string>();
  for (const u of usuarios) {
    const legacyId = Number(u.id);
    const email = String(u.email ?? "").trim().toLowerCase();
    if (!Number.isSafeInteger(legacyId) || legacyId <= 0) {
      out.push({ kind: "skip", legacy: u, reason: "id inválido" });
      continue;
    }
    if (!EMAIL_RE.test(email) || email.length > 255) {
      out.push({ kind: "skip", legacy: u, reason: "email inválido" });
      continue;
    }
    const hash = toBcryptjsHash(u.password_hash);
    const activo = isActive(u.activo);

    const byLegacy = existing.find((a) => a.ucdayLegacyId === legacyId);
    if (byLegacy) {
      usados.add(byLegacy.id);
      const changes: { accesoUcday?: boolean; status?: boolean; password?: string } = {};
      if (byLegacy.rol === "UcDay") {
        if (!activo && byLegacy.status) changes.status = false;
        if (opts.syncPasswords && hash) changes.password = hash;
      } else if (byLegacy.rol !== "Admin" && !byLegacy.accesoUcday && activo) {
        changes.accesoUcday = true;
      }
      out.push({ kind: "update", legacy: u, adminId: byLegacy.id, merged: byLegacy.rol !== "UcDay", changes });
      continue;
    }

    const byEmail = existing.find((a) => a.email.trim().toLowerCase() === email);
    if (byEmail) {
      if (byEmail.ucdayLegacyId !== null || usados.has(byEmail.id)) {
        out.push({ kind: "skip", legacy: u, reason: "la cuenta con ese email ya está vinculada a otro usuario" });
        continue;
      }
      usados.add(byEmail.id);
      const changes: { ucdayLegacyId: number; accesoUcday?: boolean } = { ucdayLegacyId: legacyId };
      if (byEmail.rol !== "Admin" && byEmail.rol !== "UcDay" && !byEmail.accesoUcday && activo) changes.accesoUcday = true;
      out.push({ kind: "update", legacy: u, adminId: byEmail.id, merged: byEmail.rol !== "UcDay", changes });
      continue;
    }

    if (emailsNuevos.has(email)) {
      out.push({ kind: "skip", legacy: u, reason: "email repetido en el sistema viejo" });
      continue;
    }
    if (!hash) {
      out.push({ kind: "skip", legacy: u, reason: "la contraseña no es bcrypt" });
      continue;
    }
    emailsNuevos.add(email);
    out.push({ kind: "create", legacy: u, email, status: activo, passwordHash: hash });
  }
  return out;
};

/** "2026-11-16 10:10:23" (hora de Buenos Aires, como guardaba PHP) → ISO. Vacío/ inválido → null. */
export const fechaHoraAr = (v: unknown): string | null => {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/.exec(String(v ?? "").trim());
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2].length === 5 ? `${m[2]}:00` : m[2]}-03:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Fecha "YYYY-MM-DD" válida (MySQL puede tener "0000-00-00") o null. */
export const fechaLegacy = (v: unknown): string | null => {
  const s = String(v ?? "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith("0000")) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
};

/**
 * Fila vieja → columnas (sin FK: las resuelve el importador con los mapas de ids). Es tolerante:
 * lo que no pasa la validación del panel se corrige y queda como aviso (no se pierde la fila).
 */
export const convertirFila = (
  e: Entidad,
  row: Record<string, unknown>,
): { columnas: Record<string, unknown>; avisos: string[] } => {
  const columnas: Record<string, unknown> = {};
  const avisos: string[] = [];
  for (const f of columnasDe(e)) {
    if (f.type === "fk") continue;
    let raw = row[f.name];
    if (f.type === "date") {
      columnas[f.name] = fechaLegacy(raw);
      continue;
    }
    if (f.type === "bool") {
      columnas[f.name] = parseBool(raw === null || raw === undefined ? "" : String(raw));
      continue;
    }
    if ((f.type === "text" || f.type === "textarea") && typeof raw === "string" && f.max && raw.trim().length > f.max) {
      avisos.push(`«${f.label}» recortado a ${f.max} caracteres`);
      raw = raw.trim().slice(0, f.max);
    }
    const r = normalizarCampo(f, raw);
    if ("error" in r) {
      const fallback =
        f.type === "enum"
          ? (f.default ?? null)
          : f.type === "money" || f.type === "money_usd" || f.type === "int"
            ? 0
            : f.required
              ? "(sin dato)"
              : null;
      avisos.push(`${r.error} (se guardó ${fallback === null ? "vacío" : `«${fallback}»`}; valor viejo: ${JSON.stringify(raw)?.slice(0, 60)})`);
      columnas[f.name] = fallback;
    } else columnas[f.name] = r.value;
  }
  return { columnas, avisos };
};

/** Nombre del archivo del logo viejo ("uploads/logos/logo_x.png") si es seguro; si no, null. */
export const logoLegacy = (v: unknown): string | null => {
  const m = /^uploads\/logos\/([A-Za-z0-9._-]{1,200})$/.exec(String(v ?? "").trim());
  if (!m || m[1].startsWith(".") || m[1].includes("..")) return null;
  return m[1];
};
