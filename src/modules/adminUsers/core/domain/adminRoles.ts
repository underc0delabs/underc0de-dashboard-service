/**
 * Roles del panel (AdminUsers.rol).
 *
 * - Admin: todo, siempre.
 * - Cualquier otra cuenta: solo las secciones de su lista de permisos (ver permissions.ts).
 *   Editor, GestionAdmin, Gestion y UcDay quedan como plantillas de permisos (PRESETS) y como
 *   etiqueta de la cuenta; para autorizar ya no se miran (salvo "admin").
 *
 * En req.auth.role el rol va en minúscula ("admin", "editor", "gestionadmin", "gestion", "ucday").
 * Un valor desconocido NUNCA se convierte en Admin: normalizeAdminRole devuelve null y quien
 * llama rechaza el pedido.
 */
export const ADMIN_ROLES = ["Admin", "Editor", "GestionAdmin", "Gestion", "UcDay"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** Roles en minúscula, como quedan en req.auth.role. */
export type AuthRole = "admin" | "editor" | "gestionadmin" | "gestion" | "ucday";

const BY_LOWER: Record<string, AdminRole> = {
  admin: "Admin",
  editor: "Editor",
  gestionadmin: "GestionAdmin",
  gestion: "Gestion",
  ucday: "UcDay",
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
