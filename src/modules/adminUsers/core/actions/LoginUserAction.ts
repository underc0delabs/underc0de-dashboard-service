import configs from "../../../../configs.js";
import { IAdminUserRepository } from "../repository/IAdminUserRepository.js";
import generateJWT from "../../../../helpers/generate-jwt.js";
import { IHashService } from "../services/IHashService.js";
import { UserNotActiveException } from "../exceptions/UserNotActiveException.js";
import { WrongCredentialsException } from "../exceptions/WrongCredentialsException.js";
import { verifyPasswordNoEnumeration } from "../../../../helpers/credentialCheck.js";
import { normalizeAdminRole } from "../domain/adminRoles.js";
import { PERMISSION_KEYS, effectivePermissions } from "../domain/permissions.js";
import { passwordFingerprint } from "../domain/passwordFingerprint.js";

export interface ILoginUserAction {
  /** `login` (email o usuario); `email` sigue funcionando para el panel anterior. */
  execute: (credentials: { login?: string; email?: string; username?: string; password: string }) => Promise<any>;
}

// Admin: JWT sin refresh, larga duración (30 días). No usa access_token_expires_seconds.
const ADMIN_TOKEN_EXPIRES_SECONDS = 60 * 60 * 24 * 30;

/**
 * Token del panel: typ "admin" y la huella de la contraseña (pwv). Si la contraseña cambia,
 * los tokens anteriores dejan de valer (lo revisa el jwtValidator en cada request).
 */
export const issueAdminToken = async (user: { id: unknown; password?: unknown }): Promise<string> => {
  const claims: Record<string, unknown> = { typ: "admin" };
  if (typeof user.password === "string" && configs.secret_key) {
    claims.pwv = passwordFingerprint(user.password, configs.secret_key as string);
  }
  return generateJWT(String(user.id), ADMIN_TOKEN_EXPIRES_SECONDS, claims);
};

export const publicAdminUser = (user: any) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  username: user.username ?? null,
  role: user.rol,
  /** Páginas del panel que ve (Admin: todas). Lo que manda es la API; esto arma el menú. */
  permisos: normalizeAdminRole(user.rol) === "Admin" ? [...PERMISSION_KEYS] : effectivePermissions(user),
  status: user.status,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

export const LoginUserAction = (
  adminUserRepository: IAdminUserRepository,
  hashService: IHashService
): ILoginUserAction => {
  return {
    execute(credentials) {
      return new Promise(async (resolve, reject) => {
        try {
          // Igual que el login de la app: cuenta inexistente y contraseña incorrecta dan
          // la misma respuesta (401 "Usuario o contraseña incorrectos") con un bcrypt siempre.
          // Se entra con el email o con el nombre de usuario (los usuarios no llevan "@").
          const raw = credentials?.login ?? credentials?.email ?? credentials?.username;
          const login = typeof raw === "string" ? raw.trim() : "";
          let user: any = null;
          if (login && login.length <= 255) {
            user = login.includes("@")
              ? adminUserRepository.getByEmailLogin
                ? await adminUserRepository.getByEmailLogin(login, true)
                : await adminUserRepository.getOne({ email: login }, true)
              : await adminUserRepository.getByUsername(login, true);
          }
          const validPassword = verifyPasswordNoEnumeration(
            (plain, hashed) => hashService.compare(plain, hashed),
            credentials?.password,
            user?.password,
          );
          if (!user || !validPassword) throw new WrongCredentialsException();
          if (user.status === false) throw new UserNotActiveException();
          // Un rol desconocido en la base no entra (nunca se asume Admin).
          if (!normalizeAdminRole(user.rol)) throw new WrongCredentialsException();
          const token = await issueAdminToken(user);
          resolve({ user: publicAdminUser(user), token });
        } catch (error) {
          reject(error);
        }
      });
    },
  };
};
