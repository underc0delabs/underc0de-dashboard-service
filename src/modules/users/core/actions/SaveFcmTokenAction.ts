import { IUserRepository } from "../repository/IMongoUserRepository.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

export interface ISaveFcmTokenAction {
  execute: (body: { token: string; userId: string }) => Promise<any>;
}

export const SaveFcmTokenAction = (
  UserRepository: IUserRepository
): ISaveFcmTokenAction => {
  return {
    execute: (body) => {
      return new Promise(async (resolve, reject) => {
        try {
          const user = await UserRepository.getById(body.userId);
          if (!user) {
            // Pasa cuando la app registra el token push antes de completar el alta.
            reject(
              new CodedError(
                ERROR_CODES.FCM_USER_NOT_FOUND,
                "Todavía no hay un usuario para registrar las notificaciones.",
                404
              )
            );
            return;
          }
          /** Solo fcmToken: el objeto user de getById trae relaciones anidadas y rompe el UPDATE. */
          await UserRepository.edit(
            { fcmToken: body.token } as any,
            String(body.userId)
          );
          resolve({ ...user, fcmToken: body.token });
        } catch (error) {
          reject(error);
        }
      });
    },
  };
};
