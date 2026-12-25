import { normalizeAdminRole } from "./adminRoles.js";
import { effectivePermissions, serializePermissions } from "./permissions.js";

/**
 * Fusión de cuentas del panel repetidas (la misma persona con dos cuentas de distinto rol).
 * Lógica pura; la ejecuta infrastructure/fusionarCuentas.ts dentro de una transacción.
 *
 * - Queda la cuenta `keep` (su email, su rol como etiqueta y su contraseña: no hay registro de
 *   último ingreso para elegir la más usada).
 * - Recibe la unión de los permisos de las dos.
 * - Si no tiene usuario y la otra sí (las cuentas de gestión entran por usuario), se lo lleva.
 * - Se lleva los ids de los sistemas viejos que no tenga (así los importadores la siguen encontrando).
 */
export type CuentaFila = {
  id: number;
  name: string;
  email: string;
  username: string | null;
  rol: string;
  status: boolean;
  permisos: string | null;
  accesoUcday: boolean;
  gestionLegacyId: number | null;
  ucdayLegacyId: number | null;
};

export type PlanFusion = {
  keepId: number;
  removeId: number;
  permisos: string;
  accesoUcday: boolean;
  /** Usuario que pasa a la cuenta que queda (null: no cambia). */
  username: string | null;
  gestionLegacyId: number | null;
  ucdayLegacyId: number | null;
  /** Qué contraseña queda y por qué. */
  password: "keep";
  avisos: string[];
};

export const planFusion = (keep: CuentaFila, remove: CuentaFila, usernameTomado: (u: string) => boolean): PlanFusion => {
  if (normalizeAdminRole(keep.rol) === "Admin" || normalizeAdminRole(remove.rol) === "Admin") {
    throw new Error(`#${keep.id}/#${remove.id}: no se fusionan cuentas Admin (revisar a mano).`);
  }
  if (keep.id === remove.id) throw new Error("La cuenta que queda y la que se borra son la misma.");
  const avisos: string[] = [];
  const permisos = serializePermissions([...effectivePermissions(keep), ...effectivePermissions(remove)]);

  let username: string | null = null;
  if (!keep.username && remove.username) {
    if (usernameTomado(remove.username)) avisos.push(`el usuario "${remove.username}" ya lo usa otra cuenta: no se pasa`);
    else username = remove.username;
  } else if (keep.username && remove.username && keep.username.toLowerCase() !== remove.username.toLowerCase()) {
    avisos.push(`la cuenta que se borra entraba con el usuario "${remove.username}": ya no va a existir`);
  }

  const legacy = (k: "gestionLegacyId" | "ucdayLegacyId"): number | null => {
    if (remove[k] === null) return null;
    if (keep[k] === null) return remove[k];
    if (keep[k] !== remove[k]) avisos.push(`${k} distinto en las dos cuentas (${keep[k]} y ${remove[k]}): queda el de #${keep.id}`);
    return null;
  };
  const gestionLegacyId = legacy("gestionLegacyId");
  const ucdayLegacyId = legacy("ucdayLegacyId");
  if (!keep.status && remove.status) avisos.push(`#${keep.id} está desactivada y #${remove.id} no: queda desactivada`);

  return {
    keepId: keep.id,
    removeId: remove.id,
    permisos,
    accesoUcday: permisos.split(",").includes("ucday"),
    username,
    gestionLegacyId,
    ucdayLegacyId,
    password: "keep",
    avisos,
  };
};

/** "Sabrina  López" → "sabrina lopez". */
export const nombreNormalizado = (s: string): string =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Grupos de cuentas con el mismo nombre normalizado o la misma parte local del email. */
export const posiblesRepetidas = (cuentas: Array<Pick<CuentaFila, "id" | "name" | "email">>): number[][] => {
  const grupos = new Map<string, Set<number>>();
  const add = (k: string, id: number) => {
    if (!grupos.has(k)) grupos.set(k, new Set());
    grupos.get(k)!.add(id);
  };
  for (const c of cuentas) {
    add(`n:${nombreNormalizado(c.name)}`, c.id);
    const local = String(c.email ?? "").split("@")[0].toLowerCase().trim();
    if (local) add(`e:${local}`, c.id);
  }
  // Unir grupos que comparten cuentas.
  const out: number[][] = [];
  const vistos = new Set<string>();
  for (const ids of grupos.values()) {
    if (ids.size < 2) continue;
    const key = [...ids].sort((a, b) => a - b).join(",");
    if (vistos.has(key)) continue;
    vistos.add(key);
    out.push(key.split(",").map(Number));
  }
  const merged: number[][] = [];
  for (const g of out) {
    const hit = merged.find((m) => m.some((id) => g.includes(id)));
    if (hit) {
      for (const id of g) if (!hit.includes(id)) hit.push(id);
    } else {
      merged.push([...g]);
    }
  }
  return merged.map((g) => g.sort((a, b) => a - b));
};
