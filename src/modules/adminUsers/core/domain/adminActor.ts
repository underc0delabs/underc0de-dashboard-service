import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { normalizeAdminRole, type AdminRole } from "./adminRoles.js";
import {
  PERMISSION_KEYS,
  PRESETS,
  ADMIN_ONLY_GRANTS,
  USER_ADMIN_PERMISSION,
  effectivePermissions,
  isPermissionKey,
  isPresetName,
  presetMatching,
  sortPermissions,
} from "./permissions.js";

/**
 * Quien hace el pedido: id, rol (minúscula) y permisos salen del token validado y de la base
 * (jwtValidator), nunca del body.
 */
export type AdminActor = { id: string; role: string; permisos?: readonly string[] };

export const forbiddenTarget = (msg = "Tu cuenta no puede administrar esa cuenta.") =>
  new CodedError(ERROR_CODES.ADM_FORBIDDEN_TARGET, msg, 403);
export const notFound = () => new CodedError(ERROR_CODES.ADM_NOT_FOUND, "Usuario inexistente", 404);
export const selfProtected = (msg: string) => new CodedError(ERROR_CODES.ADM_SELF_PROTECTED, msg, 400);
export const lastAdmin = () =>
  new CodedError(
    ERROR_CODES.ADM_LAST_ADMIN,
    "Es el único Admin activo: no se puede borrar, desactivar ni cambiar de rol.",
    409,
  );
const invalid = (msg: string) => new CodedError(ERROR_CODES.ADM_INVALID_INPUT, msg, 400);

/** Id de ruta: solo enteros positivos (otra cosa sería un 500 de Postgres). */
export const assertAdminId = (id: unknown): string => {
  const s = String(id ?? "");
  if (!/^[1-9]\d{0,9}$/.test(s) || Number(s) > 2147483647) throw notFound();
  return s;
};

export const recordOf = (row: any): any => (row && typeof row.toJSON === "function" ? row.toJSON() : row);

export const isSelf = (actor: AdminActor, target: { id?: unknown }) => String(target?.id) === String(actor.id);

export const isActorAdmin = (actor: AdminActor): boolean => actor.role === "admin";

/** Permisos del actor (si faltan, la plantilla de su rol). Admin: todos. */
export const actorPermissions = (actor: AdminActor): readonly string[] => {
  if (isActorAdmin(actor)) return PERMISSION_KEYS;
  if (Array.isArray(actor.permisos)) return actor.permisos.filter(isPermissionKey);
  const preset = Object.keys(PRESETS).find((p) => p.toLowerCase() === String(actor.role ?? "").toLowerCase());
  return preset && isPresetName(preset) ? PRESETS[preset] : [];
};

/** ¿Administra cuentas del panel? Admin, o el permiso "admins". */
export const canManageUsers = (actor: AdminActor): boolean =>
  isActorAdmin(actor) || actorPermissions(actor).includes(USER_ADMIN_PERMISSION);

/**
 * Permisos que el actor puede dar o quitar: Admin, todos; el resto, los que tiene, menos los
 * que solo da un Admin (ADMIN_ONLY_GRANTS: administrar cuentas y los que cubren algo delicado).
 */
export const grantablePermissions = (actor: AdminActor): readonly string[] =>
  isActorAdmin(actor) ? PERMISSION_KEYS : actorPermissions(actor).filter((k) => !ADMIN_ONLY_GRANTS.includes(k));

export const isAdminRecord = (target: { rol?: unknown }) => normalizeAdminRole(target?.rol) === "Admin";

/** Permisos efectivos de una cuenta (Admin: todos). */
export const targetPermissions = (target: { rol?: unknown; permisos?: unknown; accesoUcday?: unknown }): string[] =>
  isAdminRecord(target) ? [...PERMISSION_KEYS] : effectivePermissions(target);

/** Cuenta como sale de la API: `permisos` como lista efectiva (Admin: todas). Sin columnas internas. */
export const presentAdminUser = (row: any): any => {
  const r = recordOf(row);
  if (!r || typeof r !== "object") return r;
  const out = { ...r, permisos: targetPermissions(r) };
  delete out.accesoUcday;
  delete out.password;
  delete out.gestionLegacyId;
  delete out.ucdayLegacyId;
  return out;
};

/**
 * ¿El actor administra la cuenta `target`? Admin: todas. Con "admins": cuentas que no son Admin,
 * que no son la suya (la propia se edita como perfil), que no administran cuentas (un par suyo:
 * solo lo toca un Admin) y cuyos permisos tiene todos (así nunca toca a alguien con más acceso).
 */
export const managesTarget = (actor: AdminActor, target: { id?: unknown; rol?: unknown; permisos?: unknown; accesoUcday?: unknown }) => {
  if (isActorAdmin(actor)) return true;
  if (!canManageUsers(actor) || !target || isAdminRecord(target) || isSelf(actor, target)) return false;
  const theirs = targetPermissions(target);
  if (theirs.includes(USER_ADMIN_PERMISSION)) return false;
  const mine = new Set(actorPermissions(actor));
  return theirs.every((k) => mine.has(k));
};

/** Lista de permisos del body: array de claves conocidas (o texto separado por comas). */
export const parsePermissionsInput = (value: unknown): string[] => {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : null;
  if (!list || list.length > PERMISSION_KEYS.length * 2) throw invalid("Los permisos no son válidos.");
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== "string") throw invalid("Los permisos no son válidos.");
    const k = raw.trim();
    if (!k) continue;
    if (!isPermissionKey(k)) throw invalid("Hay un permiso que no existe.");
    out.push(k);
  }
  return sortPermissions(out);
};

export type RequestedAccess = { rol: AdminRole; permisos: string[] };

/**
 * Rol y permisos pedidos en el body (alta o edición). Devuelve null si el body no toca el acceso.
 *
 * - `role`/`rol` "Admin": solo un Admin lo asigna. Cualquier otro valor válido = cuenta con permisos.
 * - `permisos` (lista) o `preset` (Editor, GestionAdmin, Gestion, UcDay). Sin ninguno, en una
 *   edición quedan los actuales.
 * - Quien no es Admin solo cambia los permisos que puede dar (grantablePermissions): pedir o sacar
 *   cualquier otro es 403 (nunca da "admins" ni algo que no tiene).
 */
export const requestedAccess = (
  actor: AdminActor,
  body: any,
  target: { rol?: unknown; permisos?: unknown; accesoUcday?: unknown } | null,
): RequestedAccess | null => {
  const b = body ?? {};
  const roleInput = b.role ?? b.rol;
  const touchesRole = roleInput !== undefined && roleInput !== null && roleInput !== "";
  const touchesPerms = b.permisos !== undefined || (b.preset !== undefined && b.preset !== null && b.preset !== "");
  if (!touchesRole && !touchesPerms) {
    if (target) return null;
    throw invalid("Elegí los permisos de la cuenta.");
  }

  let rol: AdminRole | null = null;
  if (touchesRole) {
    rol = normalizeAdminRole(roleInput);
    if (!rol) throw invalid("El rol no es válido.");
  }
  const wantsAdmin = rol === "Admin" || (!touchesRole && !!target && isAdminRecord(target));
  if (wantsAdmin) {
    if (!isActorAdmin(actor)) throw forbiddenTarget("Solo un Admin puede dar el rol Admin.");
    return { rol: "Admin", permisos: [] };
  }

  const current = target && !isAdminRecord(target) ? effectivePermissions(target) : [];
  let permisos: string[];
  if (b.permisos !== undefined) permisos = parsePermissionsInput(b.permisos);
  else if (touchesPerms) {
    if (!isPresetName(b.preset)) throw invalid("La plantilla no es válida.");
    permisos = [...PRESETS[b.preset as keyof typeof PRESETS]];
  } else if (rol && isPresetName(rol) && (!target || isAdminRecord(target) || normalizeAdminRole(target.rol) !== rol)) {
    // Solo un rol de los de antes (alta, o cambio de rol): sus permisos son los de la plantilla.
    permisos = [...PRESETS[rol]];
  } else if (target && !isAdminRecord(target)) permisos = current;
  else throw invalid("Elegí los permisos de la cuenta.");

  if (!isActorAdmin(actor)) {
    const grantable = new Set(grantablePermissions(actor));
    const want = new Set(permisos);
    const had = new Set(current);
    for (const k of PERMISSION_KEYS) {
      if (!grantable.has(k) && want.has(k) !== had.has(k)) {
        throw forbiddenTarget("No podés dar ni quitar permisos que no tenés (ni el de administrar cuentas).");
      }
    }
  }

  // `rol` queda como etiqueta: la plantilla que coincide exacto, si no la pedida, si no la actual.
  const currentLabel = target && !isAdminRecord(target) ? normalizeAdminRole(target.rol) : null;
  const label = presetMatching(permisos) ?? (rol && rol !== "Admin" ? rol : null) ?? currentLabel ?? "Editor";
  return { rol: label, permisos };
};
