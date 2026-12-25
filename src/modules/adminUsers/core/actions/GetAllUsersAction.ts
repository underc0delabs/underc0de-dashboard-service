import {
  AdminActor,
  canManageUsers,
  forbiddenTarget,
  isActorAdmin,
  isSelf,
  managesTarget,
  presentAdminUser,
  recordOf,
} from "../domain/adminActor.js";
import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
export interface IGetAllUsersAction {
  execute: (query: any, actor: AdminActor) => Promise<any>;
}

/** Sin paginar del lado de la base para quien no es Admin (hay pocas cuentas y se filtran acá). */
const ALL_PAGE = 10000;

/**
 * Listado: Admin ve todas las cuentas. Con el permiso "admins": la suya y las que administra
 * (no Admin y con permisos que tiene todos; ver managesTarget). Sin ese permiso: 403.
 */
export const GetAllUsersAction = (AdminUserRepository: IAdminUserRepository): IGetAllUsersAction => {
  return {
    async execute(query, actor) {
      if (isActorAdmin(actor)) {
        const res = await AdminUserRepository.get(query ?? {});
        return { ...res, users: (res?.users ?? []).map(presentAdminUser) };
      }
      if (!canManageUsers(actor)) throw forbiddenTarget();
      const { page_count, page_number, ...rest } = query ?? {};
      const all = await AdminUserRepository.get({ ...rest, page_count: ALL_PAGE, page_number: 0 });
      const visible = (all?.users ?? []).filter((u: any) => {
        const r = recordOf(u);
        return isSelf(actor, r) || managesTarget(actor, r);
      });
      const count = Number(page_count);
      const offset = Number(page_number);
      const limit = Number.isFinite(count) && count > 0 ? count : visible.length;
      const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
      const users = visible.slice(start, start + limit).map(presentAdminUser);
      return {
        users,
        pagination: { total: visible.length, page_number: start, page_count: limit, records: users.length },
      };
    },
  };
};
