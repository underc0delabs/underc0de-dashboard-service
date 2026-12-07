import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
import generateJWT from "../../../../helpers/generate-jwt.js";
import { IHashService } from "../services/IHashService.js";
import { UserNotExistException } from "../exceptions/UserNotExistException.js";
import { UserNotActiveException } from "../exceptions/UserNotActiveException.js";
import { WrongCredentialsException } from "../exceptions/WrongCredentialsException.js";
export interface ILoginUserAction {
  execute: (credentials: { email: string; password: string }) => Promise<any>;
}
export const LoginUserAction = (
  adminUserRepository: IAdminUserRepository,
  hashService: IHashService
): ILoginUserAction => {
  return {
    execute(credentials) {
      return new Promise(async (resolve, reject) => {
        try {
          const user = await adminUserRepository.getOne({
            email: credentials.email,
          }, true);
          if (!user) throw new UserNotExistException();
          if (user.status === false) throw new UserNotActiveException();
          const validPassword = hashService.compare(
            credentials.password,
            user.password
          );
          if (!validPassword) throw new WrongCredentialsException();
          // Admin: JWT sin refresh, larga duración (30 días). No usa access_token_expires_seconds.
          const ADMIN_TOKEN_EXPIRES_SECONDS = 60 * 60 * 24 * 30;
          const token = await generateJWT(
            String(user.id),
            ADMIN_TOKEN_EXPIRES_SECONDS,
            { typ: "admin" },
          );
          resolve({
            user: {
              id: user.id,
              name: user.name,
              email: user.email,
              role: user.rol,
              status: user.status,
              createdAt: user.createdAt,
              updatedAt: user.updatedAt,
            },
            token,
          });
        } catch (error) {
          reject(error);
        }
      });
    },
  };
};
