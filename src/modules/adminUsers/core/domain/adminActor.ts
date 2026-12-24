import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { canManageRole, normalizeAdminRole, type AdminRole } from "./adminRoles.js";

/** Quien hace el pedido: id y rol (minúscula) salen del token validado, nunca del body. */
export type AdminActor = { id: string; role: string };

export const forbiddenTarget = (msg = "Tu rol no puede administrar esa cuenta.") =>
  new CodedError(ERROR_CODES.ADM_FORBIDDEN_TARGET, msg, 403);
export const notFound = () => new CodedError(ERROR_CODES.ADM_NOT_FOUND, "Usuario inexistente", 404);
export const selfProtected = (msg: string) => new CodedError(ERROR_CODES.ADM_SELF_PROTECTED, msg, 400);
export const lastAdmin = () =>
  new CodedError(
    ERROR_CODES.ADM_LAST_ADMIN,
    "Es el único Admin activo: no se puede borrar, desactivar ni cambiar de rol.",
    409,
  );

/** Id de ruta: solo enteros positivos (otra cosa sería un 500 de Postgres). */
export const assertAdminId = (id: unknown): string => {
  const s = String(id ?? "");
  if (!/^[1-9]\d{0,9}$/.test(s) || Number(s) > 2147483647) throw notFound();
  return s;
};

export const recordOf = (row: any): any => (row && typeof row.toJSON === "function" ? row.toJSON() : row);

export const isSelf = (actor: AdminActor, target: { id?: unknown }) => String(target?.id) === String(actor.id);

/** ¿El actor administra la cuenta `target` (por su rol actual)? */
export const managesTarget = (actor: AdminActor, target: { rol?: unknown }) => canManageRole(actor.role, target?.rol);

/** Rol pedido en el body: inválido → 400; fuera de lo que el actor puede asignar → 403. */
export const requestedRole = (actor: AdminActor, value: unknown): AdminRole => {
  const role = normalizeAdminRole(value);
  if (!role) throw new CodedError(ERROR_CODES.ADM_INVALID_INPUT, "El rol no es válido.", 400);
  if (!canManageRole(actor.role, role)) throw forbiddenTarget("Tu rol no puede asignar ese rol.");
  return role;
};
