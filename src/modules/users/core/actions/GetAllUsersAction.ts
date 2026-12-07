import { IUserRepository } from "../repository/IMongoUserRepository.js";
const PAGINATION_PARAMS = ["page", "per_page", "q", "filter", "sort", "order"];

export const isPaginatedUsersQuery = (query: any): boolean =>
  !!query &&
  typeof query === "object" &&
  PAGINATION_PARAMS.some(
    (key) => query[key] !== undefined && query[key] !== null && query[key] !== ""
  );

export interface IGetAllUsersAction {
  execute: (query: any) => Promise<any>;
}
export const GetAllUsersAction = (
  UserRepository: IUserRepository,
): IGetAllUsersAction => {
  return {
    execute(query) {
      return new Promise(async (resolve, reject) => {
        try {
          // Paginación opcional: solo si llega alguno de los parámetros nuevos.
          // Sin ellos se mantiene el comportamiento histórico (todos los usuarios).
          if (isPaginatedUsersQuery(query) && UserRepository.getPage) {
            resolve(await UserRepository.getPage(query));
            return;
          }
          const users = await UserRepository.get(query);
          resolve(users);
        } catch (error) {
          console.error("[GetAllUsersAction] Error getting all users", error);
          reject(error);
        }
      });
    },
  };
};
