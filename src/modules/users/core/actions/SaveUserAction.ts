import crypto from "crypto";
import IUser from "../entities/IUser.js";
import { parseBirthday } from "../../../../helpers/parseBirthday.js";
import { IUserRepository } from "../repository/IMongoUserRepository.js";
import { IHashService } from "../services/IHashService.js";

export interface ISaveUserAction {
  execute: (body: IUser, req?: any) => Promise<any>;
}

export const SaveUserAction = (
  UserRepository: IUserRepository,
  hashService: IHashService
): ISaveUserAction => {
  return {
    execute: (body, req) => {
      return new Promise(async (resolve, reject) => {
        try {
          const authId = req?.auth?.id;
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
            email: body.email,
            idNumber: body.idNumber ?? "",
            // Valores fijos: antes venían del body y el propio usuario podía darse PRO o
            // cambiar su estado/tipo al registrarse.
            userType: 0,
            status: true,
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
          resolve(result);
        } catch (error) {
          reject(error);
        }
      });
    },
  };
};
