import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
export interface IGetOneUserAction {
  execute: (query: object, includePassword?: boolean) => Promise<any>;
}
export const GetOneUserAction = (
  AdminUserRepository: IAdminUserRepository
): IGetOneUserAction => {
  return {
    execute(query, includePassword = false) {
      return new Promise(async (resolve, reject) => {
        try {
          const user = await AdminUserRepository.getOne(query, includePassword);
          resolve(user);
        } catch (error) {
          reject(error);
        }
      });
    },
  };
};
