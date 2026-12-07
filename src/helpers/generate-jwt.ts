import jwt_token from "jsonwebtoken";
import configs from "../configs.js";

/**
 * Genera un JWT de acceso con payload { id, ...claims }.
 * Los tokens del panel llevan `typ: "admin"`; los de la app no llevan typ (o `typ: "app"`).
 * El validador solo trata como admin a los tokens con `typ: "admin"`.
 * @param id - User id (string)
 * @param expiresInSeconds - Opcional. Si no se pasa, usa configs.access_token_expires_seconds (default 15 min)
 */
const generateJWT = async (
  id: string,
  expiresInSeconds?: number,
  claims: Record<string, unknown> = {}
): Promise<string> => {
  return new Promise((resolve, reject) => {
    const payload = { ...claims, id };
    const expiresIn =
      expiresInSeconds ??
      (configs as any).access_token_expires_seconds ??
      900;
    jwt_token.sign(
      payload,
      configs.secret_key as string,
      { expiresIn },
      (err: Error | null, token: string | undefined) => {
        if (err || !token) {
          reject("No se pudo generar token");
        } else {
          resolve(token);
        }
      }
    );
  });
};

export default generateJWT;
