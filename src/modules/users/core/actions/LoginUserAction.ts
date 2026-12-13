import crypto from "crypto";
import configs from "../../../../configs.js";
import generateJWT from "../../../../helpers/generate-jwt.js";
import { IRefreshTokenRepository } from "../repository/IRefreshTokenRepository.js";
import { IUserRepository } from "../repository/IMongoUserRepository.js";
import { IHashService } from "../services/IHashService.js";
import { UserNotActiveException } from "../exceptions/UserNotActiveException.js";
import { WrongCredentialsException } from "../exceptions/WrongCredentialsException.js";
import { verifyPasswordNoEnumeration } from "../../../../helpers/credentialCheck.js";

export interface ILoginUserAction {
  execute: (credentials: { username?: string; email?: string; password: string }) => Promise<any>;
}

const getRefreshTokenExpiresAt = () => {
  const days = (configs as any).refresh_token_expires_days ?? 7;
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d;
};

export const LoginUserAction = (
  userRepository: IUserRepository,
  hashService: IHashService,
  refreshTokenRepository: IRefreshTokenRepository
): ILoginUserAction => {
  return {
    execute(credentials) {
      return new Promise(async (resolve, reject) => {
        try {
          // Usuario inexistente y contraseña incorrecta responden IGUAL (401 UC-AUTH-006
          // "Usuario o contraseña incorrectos") y tardan parecido (siempre un bcrypt):
          // así no se puede averiguar qué cuentas existen.
          const rawUsername = credentials?.username ?? credentials?.email;
          const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
          const user = username
            ? await userRepository.getOneByUsernameIgnoreCase(username, true)
            : null;
          const validPassword = verifyPasswordNoEnumeration(
            (plain, hashed) => hashService.compare(plain, hashed),
            credentials?.password,
            user?.password,
          );
          if (!user || !validPassword) throw new WrongCredentialsException();
          // "Desactivada" solo se le dice a quien ya probó la contraseña correcta.
          if (!user.status) throw new UserNotActiveException();

          const expiresInSeconds = (configs as any).access_token_expires_seconds ?? 900;
          const accessToken = await generateJWT(String(user.id), expiresInSeconds);
          const refreshToken = crypto.randomBytes(32).toString("hex");
          const expiresAt = getRefreshTokenExpiresAt();
          await refreshTokenRepository.save({
            userId: (user as any).id,
            token: refreshToken,
            expiresAt,
          });

          const { password, ...userWithoutPassword } = user;
          resolve({
            user: userWithoutPassword,
            accessToken,
            token: accessToken,
            refreshToken,
            expiresIn: expiresInSeconds,
          });
        } catch (error) {
          reject(error);
        }
      });
    },
  };
};