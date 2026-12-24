/**
 * Importación del sistema de gestión en PHP (MySQL undercom_bd) al panel. Re-ejecutable: se
 * corre ahora y otra vez en el corte final, sin duplicar (cada fila guarda su id viejo).
 *
 * Este archivo tiene la parte pura (qué hacer con cada usuario, conversión de hashes);
 * infrastructure/legacyImporter.ts lo aplica en una transacción.
 */
import { USERNAME_RE } from "../../adminUsers/core/domain/adminUserInput.js";

export type LegacyUsuario = {
  id: number | string;
  nombre: string;
  usuario: string;
  clave: string;
  rol: "admin" | "staff" | string;
  activo: number | string | boolean;
  creado_en?: string | null;
};
export type LegacyStaff = {
  id: number | string;
  nombre_apellido: string;
  telefono: string;
  email: string | null;
  fecha_nacimiento: string | null;
  estado: string;
};
export type LegacyArea = { id: number | string; nombre: string; encargado_id: number | string | null };
export type LegacyStaffArea = { staff_id: number | string; area_id: number | string };
export type LegacyExport = {
  usuarios: LegacyUsuario[];
  staff: LegacyStaff[];
  areas: LegacyArea[];
  staff_area: LegacyStaffArea[];
};

export type ExistingAdmin = {
  id: number;
  name: string;
  email: string;
  username: string | null;
  rol: string;
  status: boolean;
  gestionLegacyId: number | null;
};

export type UserAction =
  | { kind: "create"; legacy: LegacyUsuario; rol: "GestionAdmin" | "Gestion"; status: boolean; passwordHash: string }
  | {
      kind: "update";
      legacy: LegacyUsuario;
      adminId: number;
      /** merged: cuenta del panel que ya existía (se conserva su rol y su contraseña). */
      merged: boolean;
      changes: { username?: string; gestionLegacyId?: number; status?: boolean; password?: string };
    }
  | { kind: "skip"; legacy: LegacyUsuario; reason: string };

const BCRYPT_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/**
 * PHP guarda bcrypt como $2y$; bcryptjs acepta $2a$/$2b$. Es el mismo algoritmo: solo cambia
 * el prefijo, así cada persona sigue entrando con su contraseña de siempre. null si no es bcrypt.
 */
export const toBcryptjsHash = (hash: unknown): string | null => {
  if (typeof hash !== "string" || !BCRYPT_RE.test(hash)) return null;
  return hash.startsWith("$2y$") ? `$2b$${hash.slice(4)}` : hash;
};

/** Nombre comparable: sin acentos, minúsculas, espacios simples. */
export const normalizeName = (s: unknown): string =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const isActive = (v: unknown) => v === true || v === 1 || v === "1";
const GESTION_ROLES = new Set(["Gestion", "GestionAdmin"]);

/**
 * Qué hacer con cada usuario de gestión:
 * 1. Ya importado (gestionLegacyId) → solo se completa el usuario si falta; si en gestión está
 *    inactivo y la cuenta es de rol de gestión, se desactiva (nunca se reactiva desde acá);
 *    con syncPasswords se copia su contraseña de gestión (solo cuentas de rol de gestión).
 * 2. Ya existe una cuenta con ese usuario → se vincula (gestionLegacyId).
 * 3. Una sola cuenta del panel con el mismo nombre y sin usuario → se fusiona: queda su rol y su
 *    contraseña del panel, se le agrega el usuario de gestión.
 * 4. Si no → cuenta nueva: admin → GestionAdmin, staff → Gestion, con su hash de gestión.
 */
export const planUserImport = (
  usuarios: LegacyUsuario[],
  existing: ExistingAdmin[],
  opts: { syncPasswords?: boolean } = {},
): UserAction[] => {
  const actions: UserAction[] = [];
  const claimedUsernames = new Map<string, number>(); // username en minúscula → adminId (o -1 si es alta nueva)
  for (const a of existing) if (a.username) claimedUsernames.set(a.username.toLowerCase(), a.id);
  const usedAdminIds = new Set<number>();

  for (const u of usuarios) {
    const legacyId = Number(u.id);
    const username = String(u.usuario ?? "").trim();
    const lower = username.toLowerCase();
    if (!Number.isSafeInteger(legacyId) || legacyId <= 0) {
      actions.push({ kind: "skip", legacy: u, reason: "id inválido" });
      continue;
    }
    if (!USERNAME_RE.test(username)) {
      actions.push({ kind: "skip", legacy: u, reason: "usuario con formato inválido" });
      continue;
    }
    const hash = toBcryptjsHash(u.clave);

    const byLegacy = existing.find((a) => a.gestionLegacyId === legacyId);
    if (byLegacy) {
      usedAdminIds.add(byLegacy.id);
      const changes: { username?: string; status?: boolean; password?: string } = {};
      const owner = claimedUsernames.get(lower);
      if (!byLegacy.username && (owner === undefined || owner === byLegacy.id)) {
        changes.username = username;
        claimedUsernames.set(lower, byLegacy.id);
      }
      if (GESTION_ROLES.has(byLegacy.rol)) {
        if (!isActive(u.activo) && byLegacy.status) changes.status = false;
        if (opts.syncPasswords && hash) changes.password = hash;
      }
      actions.push({ kind: "update", legacy: u, adminId: byLegacy.id, merged: !GESTION_ROLES.has(byLegacy.rol), changes });
      continue;
    }

    const ownerId = claimedUsernames.get(lower);
    if (ownerId !== undefined) {
      const owner = existing.find((a) => a.id === ownerId);
      if (!owner || owner.gestionLegacyId !== null || usedAdminIds.has(ownerId)) {
        actions.push({ kind: "skip", legacy: u, reason: "el usuario ya lo usa otra cuenta del panel" });
        continue;
      }
      usedAdminIds.add(ownerId);
      actions.push({
        kind: "update",
        legacy: u,
        adminId: ownerId,
        merged: !GESTION_ROLES.has(owner.rol),
        changes: { gestionLegacyId: legacyId },
      });
      continue;
    }

    const sameName = existing.filter(
      (a) =>
        normalizeName(a.name) === normalizeName(u.nombre) &&
        a.gestionLegacyId === null &&
        !a.username &&
        !usedAdminIds.has(a.id),
    );
    if (sameName.length === 1) {
      const admin = sameName[0];
      usedAdminIds.add(admin.id);
      claimedUsernames.set(lower, admin.id);
      actions.push({
        kind: "update",
        legacy: u,
        adminId: admin.id,
        merged: true,
        changes: { username, gestionLegacyId: legacyId },
      });
      continue;
    }
    if (sameName.length > 1) {
      actions.push({ kind: "skip", legacy: u, reason: "varias cuentas del panel con el mismo nombre" });
      continue;
    }

    if (!hash) {
      actions.push({ kind: "skip", legacy: u, reason: "la contraseña de gestión no es bcrypt" });
      continue;
    }
    claimedUsernames.set(lower, -1);
    actions.push({
      kind: "create",
      legacy: u,
      rol: u.rol === "admin" ? "GestionAdmin" : "Gestion",
      status: isActive(u.activo),
      passwordHash: hash,
    });
  }
  return actions;
};

/** "" → null; recorta espacios. */
export const cleanText = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
};

/** "YYYY-MM-DD" (o "0000-00-00" de MySQL) → fecha o null. */
export const cleanDate = (v: unknown): string | null => {
  const s = cleanText(v);
  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s) || s.startsWith("0000")) return null;
  return s.slice(0, 10);
};

export const cleanEstado = (v: unknown): "activo" | "inactivo" => (v === "inactivo" ? "inactivo" : "activo");
