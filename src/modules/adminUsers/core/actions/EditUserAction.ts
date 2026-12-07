import IAdminUser from "../entities/IAdminUser.js";
import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
import { IHashService } from "../services/IHashService.js";

export interface IEditAdminUserAction {
  execute: (body: IAdminUser, id: string) => Promise<any>;
}
export const EditAdminUserAction = (
  AdminUserRepository: IAdminUserRepository,
  hashService: IHashService
): IEditAdminUserAction => {
  return {
    execute(body, id) {
      return new Promise(async (resolve, reject) => {
        try {
          const { password } = body;
          if (password) {
            body.password = hashService.hash(password);
          }
          // Antes: sin `role` en el body, el usuario pasaba a Admin.
          const { role, ...rest } = body as any;
          const changes: any = { ...rest, updatedAt: new Date() };
          if (role !== undefined && role !== null && role !== "") {
            changes.rol = String(role).toLowerCase() === "editor" ? "Editor" : "Admin";
          }
          await AdminUserRepository.edit(changes, id);
          const result = await AdminUserRepository.getById(id);
          resolve(result);
        } catch (error) {
          reject(error);
        }
      });
    },
  };
};
