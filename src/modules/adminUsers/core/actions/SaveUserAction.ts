import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { AdminActor, canManageUsers, forbiddenTarget, presentAdminUser, requestedAccess } from "../domain/adminActor.js";
import { serializePermissions } from "../domain/permissions.js";
import {
  parseEmail,
  parseName,
  parseNewPassword,
  parseStatus,
  parseUsername,
  placeholderEmailFor,
} from "../domain/adminUserInput.js";
import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
import { IHashService } from "../services/IHashService.js";

export interface ISaveUserAction {
  execute: (body: any, actor: AdminActor) => Promise<any>;
}

/**
 * Alta de una cuenta del panel. Solo campos conocidos (nada de id, fechas ni gestionLegacyId desde
 * el body). Hace falta el acceso: rol "Admin" (solo lo da un Admin) o una lista de permisos / una
 * plantilla. Quien no es Admin solo da permisos que tiene, nunca "admins" (ver requestedAccess).
 */
export const SaveUserAction = (
  AdminUserRepository: IAdminUserRepository,
  hashService: IHashService
): ISaveUserAction => {
  return {
    async execute(body, actor) {
      const b = body ?? {};
      if (!canManageUsers(actor)) throw forbiddenTarget();
      const access = requestedAccess(actor, b, null) as NonNullable<ReturnType<typeof requestedAccess>>;
      const name = parseName(b.name);
      const username = parseUsername(b.username);
      const email = parseEmail(b.email);
      if (!email && !username) {
        throw new CodedError(ERROR_CODES.ADM_INVALID_INPUT, "Hace falta un email o un nombre de usuario.", 400);
      }
      const password = parseNewPassword(b.password);
      const status = b.status === undefined ? true : parseStatus(b.status);
      const finalEmail = email ?? placeholderEmailFor(username as string);

      const conflict = await AdminUserRepository.findConflict({ email: finalEmail, username });
      if (conflict) {
        throw new CodedError(
          ERROR_CODES.ADM_DUPLICATE,
          conflict === "email" ? "Ese email ya lo usa otra cuenta del panel." : "Ese nombre de usuario ya existe.",
          409,
        );
      }
      const now = new Date();
      const created = await AdminUserRepository.save({
        name,
        email: finalEmail,
        username,
        password: hashService.hash(password),
        rol: access.rol,
        permisos: serializePermissions(access.permisos),
        // Columna de antes: se mantiene igual a la lista (la leen los importadores).
        accesoUcday: access.permisos.includes("ucday"),
        status,
        createdAt: now,
        updatedAt: now,
      });
      return presentAdminUser(created);
    },
  };
};
