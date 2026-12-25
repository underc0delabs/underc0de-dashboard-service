import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { verifyPasswordNoEnumeration } from "../../../../helpers/credentialCheck.js";
import {
  AdminActor,
  assertAdminId,
  forbiddenTarget,
  isSelf,
  lastAdmin,
  managesTarget,
  notFound,
  presentAdminUser,
  recordOf,
  requestedAccess,
  selfProtected,
  targetPermissions,
} from "../domain/adminActor.js";
import { serializePermissions } from "../domain/permissions.js";
import {
  isPlaceholderEmail,
  parseEmail,
  parseName,
  parseNewPassword,
  parseStatus,
  parseUsername,
} from "../domain/adminUserInput.js";
import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
import { IHashService } from "../services/IHashService.js";

export interface IEditAdminUserAction {
  /** Devuelve la cuenta actualizada; si cambiaste tu propia contraseña, también `passwordChangedBySelf`. */
  execute: (body: any, id: string, actor: AdminActor) => Promise<any>;
}

/**
 * Edición de una cuenta del panel.
 *
 * - Quien administra la cuenta (Admin: todas; con el permiso "admins": cuentas no Admin cuyos
 *   permisos tiene todos) cambia nombre, email, usuario, contraseña, permisos y estado. Solo da o
 *   quita permisos que puede dar (requestedAccess): nunca Admin ni "admins" si no es Admin.
 * - Sobre tu propia cuenta: solo nombre y contraseña (un Admin además email y usuario).
 * - Nadie se desactiva ni se cambia el rol o los permisos a sí mismo, y el último Admin activo no se baja.
 * - Para cambiar tu propia contraseña hace falta la actual (como en el perfil de gestión).
 * - Sin `role` en el body el rol no cambia (antes pasaba a Admin) y un rol desconocido es 400.
 */
export const EditAdminUserAction = (
  AdminUserRepository: IAdminUserRepository,
  hashService: IHashService
): IEditAdminUserAction => {
  return {
    async execute(body, id, actor) {
      const b = body ?? {};
      const target = recordOf(await AdminUserRepository.getById(assertAdminId(id)));
      if (!target) throw notFound();
      const self = isSelf(actor, target);
      const manager = managesTarget(actor, target);
      if (!self && !manager) throw forbiddenTarget();

      const changes: Record<string, unknown> = {};
      if (b.name !== undefined) changes.name = parseName(b.name);

      let passwordChangedBySelf = false;
      if (b.password !== undefined && b.password !== null && b.password !== "") {
        const password = parseNewPassword(b.password);
        if (self) {
          const withHash = recordOf(await AdminUserRepository.getOne({ id: target.id }, true));
          const ok = verifyPasswordNoEnumeration(
            (plain, hashed) => hashService.compare(plain, hashed),
            b.currentPassword,
            withHash?.password,
          );
          if (!ok) {
            throw new CodedError(ERROR_CODES.ADM_WRONG_CURRENT_PASSWORD, "La contraseña actual no es correcta.", 400);
          }
          passwordChangedBySelf = true;
        }
        changes.password = hashService.hash(password);
      }

      if (manager) {
        if (b.email !== undefined) {
          const email = parseEmail(b.email);
          // Vacío: queda el email actual (las cuentas solo con usuario tienen un email reservado).
          if (email && email !== target.email) changes.email = email;
        }
        if (b.username !== undefined) {
          const username = parseUsername(b.username);
          // Vacío: queda el usuario actual (no se puede dejar una cuenta sin forma de entrar).
          if (username && username !== target.username) changes.username = username;
        }
        const access = requestedAccess(actor, b, target);
        if (access) {
          const before = target.rol === "Admin" ? "Admin" : serializePermissions(targetPermissions(target));
          const after = access.rol === "Admin" ? "Admin" : serializePermissions(access.permisos);
          if (before !== after || (access.rol !== target.rol && access.rol === "Admin")) {
            if (self) throw selfProtected("No podés cambiar tu propio rol ni tus permisos.");
          }
          if (access.rol !== target.rol) changes.rol = access.rol;
          const permisos = access.rol === "Admin" ? "" : serializePermissions(access.permisos);
          if (permisos !== (target.permisos ?? null)) changes.permisos = permisos;
          const acceso = access.rol !== "Admin" && access.permisos.includes("ucday");
          if (acceso !== (target.accesoUcday === true)) changes.accesoUcday = acceso;
          if (self && (changes.rol !== undefined || changes.permisos !== undefined || changes.accesoUcday !== undefined)) {
            // Solo se normaliza la forma guardada (mismos permisos): no hace falta tocar la propia cuenta.
            delete changes.rol;
            delete changes.permisos;
            delete changes.accesoUcday;
          }
        }
        if (b.status !== undefined) {
          const status = parseStatus(b.status);
          if (status !== (target.status !== false)) {
            if (self && status === false) throw selfProtected("No podés desactivar tu propio usuario.");
            changes.status = status;
          }
        }
        const losesAdmin =
          target.rol === "Admin" &&
          target.status !== false &&
          ((changes.rol !== undefined && changes.rol !== "Admin") || changes.status === false);
        if (losesAdmin && (await AdminUserRepository.countActiveByRole("Admin", target.id)) === 0) {
          throw lastAdmin();
        }
        if (changes.email !== undefined || changes.username !== undefined) {
          const conflict = await AdminUserRepository.findConflict({
            email: (changes.email as string | undefined) ?? null,
            username: (changes.username as string | undefined) ?? null,
            excludeId: target.id,
          });
          if (conflict) {
            throw new CodedError(
              ERROR_CODES.ADM_DUPLICATE,
              conflict === "email" ? "Ese email ya lo usa otra cuenta del panel." : "Ese nombre de usuario ya existe.",
              409,
            );
          }
        }
        if (isPlaceholderEmail(changes.email ?? target.email) && !(changes.username ?? target.username)) {
          throw new CodedError(ERROR_CODES.ADM_INVALID_INPUT, "Hace falta un email o un nombre de usuario.", 400);
        }
      }

      if (Object.keys(changes).length) {
        changes.updatedAt = new Date();
        await AdminUserRepository.edit(changes as any, String(target.id));
      }
      const result = presentAdminUser(await AdminUserRepository.getById(String(target.id)));
      return passwordChangedBySelf ? { ...result, passwordChangedBySelf } : result;
    },
  };
};
