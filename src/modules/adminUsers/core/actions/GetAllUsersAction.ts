import { manageableRoles } from "../domain/adminRoles.js";
import { AdminActor } from "../domain/adminActor.js";
import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
export interface IGetAllUsersAction {
  execute: (query: any, actor: AdminActor) => Promise<any>;
}
/** Listado: Admin ve todas las cuentas; GestionAdmin solo las de gestión. */
export const GetAllUsersAction = (
  AdminUserRepository: IAdminUserRepository
): IGetAllUsersAction => {
  return {
    async execute(query, actor) {
      const roles = manageableRoles(actor.role);
      const scope = actor.role === "admin" ? undefined : { roles };
      return await AdminUserRepository.get(query ?? {}, scope);
    },
  };
};
