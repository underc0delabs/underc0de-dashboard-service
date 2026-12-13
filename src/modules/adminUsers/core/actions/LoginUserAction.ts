import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
import generateJWT from "../../../../helpers/generate-jwt.js";
import { IHashService } from "../services/IHashService.js";
import { UserNotActiveException } from "../exceptions/UserNotActiveException.js";
import { WrongCredentialsException } from "../exceptions/WrongCredentialsException.js";
import { verifyPasswordNoEnumeration } from "../../../../helpers/credentialCheck.js";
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
          // Igual que el login de la app: email inexistente y contraseña incorrecta dan
          // la misma respuesta (401 "Usuario o contraseña incorrectos") con un bcrypt siempre.
          const email = typeof credentials?.email === "string" ? credentials.email.trim() : "";
          const user = email ? await adminUserRepository.getOne({ email }, true) : null;
          const validPassword = verifyPasswordNoEnumeration(
            (plain, hashed) => hashService.compare(plain, hashed),
            credentials?.password,
            user?.password,
          );
          if (!user || !validPassword) throw new WrongCredentialsException();
          if (user.status === false) throw new UserNotActiveException();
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
