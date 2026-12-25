import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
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
  selfProtected,
} from "../domain/adminActor.js";
import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";

export interface IRemoveAdminUserAction {
  execute: (id: string, actor: AdminActor) => Promise<any>;
}

/** Baja de una cuenta del panel: nunca la propia, solo si la administrás (managesTarget) y nunca el último Admin activo. */
export const RemoveUserAction = (
  AdminUserRepository: IAdminUserRepository
): IRemoveAdminUserAction => {
  return {
    async execute(id, actor) {
      const user = recordOf(await AdminUserRepository.getById(assertAdminId(id)));
      if (!user) throw notFound();
      if (isSelf(actor, user)) throw selfProtected("No podés eliminar tu propio usuario.");
      if (!managesTarget(actor, user)) throw forbiddenTarget();
      if (
        user.rol === "Admin" &&
        user.status !== false &&
        (await AdminUserRepository.countActiveByRole("Admin", user.id)) === 0
      ) {
        throw lastAdmin();
      }
      try {
        await AdminUserRepository.remove(String(user.id));
      } catch (error: any) {
        if (error?.name === "SequelizeForeignKeyConstraintError") {
          throw new CodedError(
            ERROR_CODES.ADM_IN_USE,
            "No se puede eliminar: tiene registros asociados (por ejemplo, notificaciones que creó). Desactivala en su lugar.",
            409,
          );
        }
        throw error;
      }
      return presentAdminUser(user);
    },
  };
};
