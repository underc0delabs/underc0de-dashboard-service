import crypto from "crypto";
import IUser from "../entities/IUser.js";
import {
  checkBirthday,
  isBlankBirthday,
  requireValidBirthday,
} from "../../../../helpers/birthdayInput.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { normalizeExternalAvatar } from "../../../../helpers/externalAvatar.js";
import { missingSignupFields } from "../domain/profileCompleteness.js";
import { IUserRepository } from "../repository/IMongoUserRepository.js";
import { IHashService } from "../services/IHashService.js";

export interface ISaveUserAction {
  execute: (body: IUser, req?: any) => Promise<any>;
}

/** Se llama después de crear una cuenta nueva desde la app (p. ej. registrar referido). */
export type OnUserCreated = (user: any, body: any) => Promise<unknown>;
const trimOrNull = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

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
              // El email no se cambia desde la app: viene del foro y ayudaba a
              // identificar la cuenta (mismo criterio que EditUserAction).
              idNumber: body.idNumber,
              // Sin fecha no se toca; una fecha inválida o fuera de rango es un 400.
              birthday: isBlankBirthday(body.birthday)
                ? undefined
                : requireValidBirthday(body.birthday),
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
          // Alta en 30 segundos: solo nombre y apellido son obligatorios. Teléfono,
          // nacimiento, país y provincia se completan después desde Perfil.
          const missing = missingSignupFields(body);
          if (missing.length > 0) {
            throw new CodedError(
              ERROR_CODES.USR_SIGNUP_MISSING_FIELDS,
              `Faltan datos para crear la cuenta: ${missing.join(", ")}`,
              400,
            );
          }
          // Sin fecha queda en null: antes se guardaba la fecha del alta y el
          // perfil parecía completo con un cumpleaños inventado.
          // Una fecha inválida o fuera de rango tampoco se inventa: queda en null y
          // la app la pide después (no se corta el alta por esto).
          const birthdayCheck = isBlankBirthday(body.birthday)
            ? null
            : checkBirthday(body.birthday);
          const birthday = birthdayCheck?.ok ? birthdayCheck.date : null;
          // Avatar del foro (lo trae el validador al leer userData con el token
          // del foro); nunca del body, para que nadie ponga una URL arbitraria.
          const forumAvatar = normalizeExternalAvatar(auth.forumAvatar);
          // Alta con token del foro: el username es el del foro (si no, alguien podía
          // crear una cuenta con el nombre de otro miembro y que se le vinculara).
          const forumName =
            !isDashboard && auth.isNewUser && typeof auth.memberName === "string" ? auth.memberName.trim() : "";
          const user: any = {
            username: forumName || body.username,
            name: String(body.name).trim(),
            lastname: String(body.lastname ?? "").trim(),
            phone: trimOrNull(body.phone) ?? "",
            // Alta desde la app con token del foro: el email es el de esa cuenta,
            // no el del formulario (si no, cualquiera podía registrar el email de otro).
            email: !isDashboard && auth.isNewUser && auth.email ? auth.email : body.email,
            idNumber: body.idNumber ?? "",
            // Valores fijos: antes venían del body y el propio usuario podía darse PRO o
            // cambiar su estado/tipo al registrarse.
            userType: 0,
            status: isDashboard && typeof body.status === "boolean" ? body.status : true,
            birthday,
            country: trimOrNull((body as any).country),
            province: trimOrNull((body as any).province),
            avatar: forumAvatar,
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
