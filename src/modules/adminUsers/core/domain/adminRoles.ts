/**
 * Roles del panel (AdminUsers.rol).
 *
 * - Admin: todo, incluida la gestión interna.
 * - Editor: las secciones de la app que no son exclusivas de Admin. No ve la gestión.
 * - GestionAdmin: toda la gestión interna (staff, áreas…) y las cuentas Gestion/GestionAdmin.
 *   No ve las secciones de la app.
 * - Gestion: staff de la gestión interna. Solo las secciones de gestión y su perfil.
 *
 * En req.auth.role el rol va en minúscula ("admin", "editor", "gestionadmin", "gestion").
 * Un valor desconocido NUNCA se convierte en Admin: normalizeAdminRole devuelve null y quien
 * llama rechaza el pedido.
 */
export const ADMIN_ROLES = ["Admin", "Editor", "GestionAdmin", "Gestion"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** Roles en minúscula, como quedan en req.auth.role. */
export type AuthRole = "admin" | "editor" | "gestionadmin" | "gestion";

const BY_LOWER: Record<string, AdminRole> = {
  admin: "Admin",
  editor: "Editor",
  gestionadmin: "GestionAdmin",
  gestion: "Gestion",
};

/** "admin" | "Admin" | "GESTIONADMIN"… → rol canónico; cualquier otra cosa → null. */
export const normalizeAdminRole = (value: unknown): AdminRole | null => {
  if (typeof value !== "string") return null;
  return BY_LOWER[value.trim().toLowerCase()] ?? null;
};

/** Rol guardado en la base → rol de req.auth (minúscula). Desconocido → "" (sin permisos). */
export const toAuthRole = (rol: unknown): AuthRole | "" => {
  const r = normalizeAdminRole(rol);
  return r ? (r.toLowerCase() as AuthRole) : "";
};

/** Roles que ven las secciones de la app (todo lo que no es gestión). */
export const APP_PANEL_ROLES: readonly AuthRole[] = ["admin", "editor"];
/** Roles que ven las secciones de gestión. */
export const GESTION_ROLES: readonly AuthRole[] = ["admin", "gestionadmin", "gestion"];
/** Roles que administran cuentas del panel (Admin: todas; GestionAdmin: solo las de gestión). */
export const USER_MANAGER_ROLES: readonly AuthRole[] = ["admin", "gestionadmin"];

/** Roles confinados a la gestión: fuera de /gestion y de su cuenta, todo es 403. */
export const isGestionOnlyRole = (role: unknown): boolean => role === "gestion" || role === "gestionadmin";

/** Roles de cuentas que puede crear, editar o borrar quien tiene `actorRole`. */
export const manageableRoles = (actorRole: unknown): readonly AdminRole[] => {
  if (actorRole === "admin") return ADMIN_ROLES;
  if (actorRole === "gestionadmin") return ["GestionAdmin", "Gestion"];
  return [];
};

export const canManageRole = (actorRole: unknown, targetRole: unknown): boolean => {
  const target = normalizeAdminRole(targetRole);
  return target !== null && manageableRoles(actorRole).includes(target);
};
