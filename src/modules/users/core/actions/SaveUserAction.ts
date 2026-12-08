import crypto from "crypto";
import IUser from "../entities/IUser.js";
import { parseBirthday } from "../../../../helpers/parseBirthday.js";
import { IUserRepository } from "../repository/IMongoUserRepository.js";
import { IHashService } from "../services/IHashService.js";

export interface ISaveUserAction {
  execute: (body: IUser, req?: any) => Promise<any>;
}

/** Se llama después de crear una cuenta nueva desde la app (p. ej. registrar referido). */
export type OnUserCreated = (user: any, body: any) => Promise<unknown>;

export const SaveUserAction = (
  UserRepository: IUserRepository,
  hashService: IHashService,
  onUserCreated?: OnUserCreated
): ISaveUserAction => {
  return {
    execute: (body, req) => {
      return new Promise(async (resolve, reject) => {
        try {
          const auth = req?.auth ?? {};
          // Un usuario del panel crea usuarios; antes su id (de AdminUsers) se
          // tomaba como id de la app y se editaba a otro usuario.
          const isDashboard = Boolean(auth.isDashboardUser);
          const authId = isDashboard ? null : auth.id;
          if (authId) {
            const payload: any = {
              name: body.name,
              lastname: body.lastname,
              phone: body.phone,
              email: body.email,
              idNumber: body.idNumber,
              birthday:
                body.birthday instanceof Date
                  ? body.birthday
                  : typeof body.birthday === "string"
                    ? parseBirthday(body.birthday)
                    : body.birthday,
              country: (body as any).country,
              province: (body as any).province,
            };
            if (body.password) {
              payload.password = hashService.hash(body.password);
            }
            await UserRepository.edit(payload, authId);
            const updated = await UserRepository.getById(authId);
            resolve(updated);
            return;
          }
          const birthday =
            body.birthday instanceof Date
              ? body.birthday
              : typeof body.birthday === "string"
                ? parseBirthday(body.birthday)
                : new Date();
          const user: any = {
            username: body.username,
            name: body.name,
            lastname: body.lastname ?? "",
            phone: body.phone ?? "",
            // Alta desde la app con token del foro: el email es el de esa cuenta,
            // no el del formulario (si no, cualquiera podía registrar el email de otro).
            email: !isDashboard && auth.isNewUser && auth.email ? auth.email : body.email,
            idNumber: body.idNumber ?? "",
            // Valores fijos: antes venían del body y el propio usuario podía darse PRO o
            // cambiar su estado/tipo al registrarse.
            userType: 0,
            status: isDashboard && typeof body.status === "boolean" ? body.status : true,
            birthday,
            country: (body as any).country ?? null,
            province: (body as any).province ?? null,
            is_pro: false,
            mercadopago_email:
              (body as any).mercadopago_email ??
              (body as any).mercadopagoEmail ??
              null,
            password: hashService.hash(body.password || crypto.randomBytes(32).toString("hex")),
          };
          if (user.mercadopago_email == null || user.mercadopago_email === "") {
            delete user.mercadopago_email;
          }
          const result = await UserRepository.save(user);
          if (onUserCreated && !isDashboard) {
            // Un fallo acá (p. ej. código de invitación inválido) no frena el alta.
            await onUserCreated(result, body).catch((error) => {
              console.warn("[users] onUserCreated falló:", error?.message ?? error);
            });
          }
          resolve(result);
        } catch (error) {
          reject(error);
        }
      });
    },
  };
};
