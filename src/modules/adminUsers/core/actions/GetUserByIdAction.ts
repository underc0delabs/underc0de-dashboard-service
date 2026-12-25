import { AdminActor, assertAdminId, forbiddenTarget, isSelf, managesTarget, notFound, presentAdminUser, recordOf } from "../domain/adminActor.js";
import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
export interface IGetAdminUserByIdAction {
  execute: (id: string, actor: AdminActor) => Promise<any>;
}
/** Una cuenta: la propia, o una que administrás (ver managesTarget). */
export const GetAdminUserByIdAction = (
  AdminUserRepository: IAdminUserRepository
): IGetAdminUserByIdAction => {
  return {
    async execute(id, actor) {
      const user = recordOf(await AdminUserRepository.getById(assertAdminId(id)));
      if (!user) throw notFound();
      if (!isSelf(actor, user) && !managesTarget(actor, user)) throw forbiddenTarget();
      return presentAdminUser(user);
    },
  };
};
