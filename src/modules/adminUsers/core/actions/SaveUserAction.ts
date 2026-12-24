import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { AdminActor, recordOf, requestedRole } from "../domain/adminActor.js";
import {
  parseEmail,
  parseName,
  parseAccesoUcday,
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
 * Alta de una cuenta del panel. Solo campos conocidos (nada de id, rol crudo, fechas ni
 * gestionLegacyId desde el body). El rol es obligatorio: antes, sin rol, la cuenta quedaba Admin.
 * Admin crea cualquier rol; GestionAdmin solo Gestion y GestionAdmin.
 */
export const SaveUserAction = (
  AdminUserRepository: IAdminUserRepository,
  hashService: IHashService
): ISaveUserAction => {
  return {
    async execute(body, actor) {
      const b = body ?? {};
      const rol = requestedRole(actor, b.role ?? b.rol);
      const name = parseName(b.name);
      const username = parseUsername(b.username);
      const email = parseEmail(b.email);
      if (!email && !username) {
        throw new CodedError(ERROR_CODES.ADM_INVALID_INPUT, "Hace falta un email o un nombre de usuario.", 400);
      }
      const password = parseNewPassword(b.password);
      const status = b.status === undefined ? true : parseStatus(b.status);
      // Acceso a Underc0de Day para cuentas de otro rol: solo lo da un Admin.
      const accesoUcday = actor.role === "admin" && b.accesoUcday !== undefined ? parseAccesoUcday(b.accesoUcday) : false;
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
        rol,
        status,
        accesoUcday,
        createdAt: now,
        updatedAt: now,
      });
      const out = { ...recordOf(created) };
      delete out.password;
      delete out.gestionLegacyId;
      delete out.ucdayLegacyId;
      return out;
    },
  };
};
