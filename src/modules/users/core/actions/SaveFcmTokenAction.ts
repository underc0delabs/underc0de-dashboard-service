import { IUserRepository } from "../repository/IMongoUserRepository.js";
import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import {
  isValidPushToken,
  type PushTokenStore,
} from "../../../notifications/core/pushTokens.js";
import { PushTokenRepository } from "../../../notifications/infrastructure/repository/PushTokenRepository.js";

export interface ISaveFcmTokenAction {
  execute: (body: { token: string; userId: string }) => Promise<any>;
  /** Logout: el dispositivo deja de recibir push de esta cuenta. */
  remove: (body: { token: string; userId: string }) => Promise<{ removed: boolean }>;
}

const invalidToken = () =>
  new CodedError(ERROR_CODES.FCM_INVALID_TOKEN, "El token de notificaciones no es válido.", 400);

/**
 * Registra el token push del dispositivo (uno por dispositivo, hasta 5 por cuenta).
 * Users.fcmToken queda con el último por compatibilidad.
 */
export const SaveFcmTokenAction = (
  UserRepository: IUserRepository,
  pushTokens: PushTokenStore = PushTokenRepository(),
): ISaveFcmTokenAction => {
  return {
    async execute(body) {
      const token = typeof body?.token === "string" ? body.token.trim() : "";
      if (!isValidPushToken(token)) throw invalidToken();
      const user = await UserRepository.getById(body.userId);
      if (!user) {
        // Pasa cuando la app registra el token push antes de completar el alta.
        throw new CodedError(
          ERROR_CODES.FCM_USER_NOT_FOUND,
          "Todavía no hay un usuario para registrar las notificaciones.",
          404,
        );
      }
      await pushTokens.register(Number(body.userId), token);
      return { ...user, fcmToken: token };
    },

    async remove(body) {
      const token = typeof body?.token === "string" ? body.token.trim() : "";
      if (!isValidPushToken(token)) throw invalidToken();
      const userId = Number(body.userId);
      if (!Number.isSafeInteger(userId) || userId <= 0) return { removed: false };
      return { removed: await pushTokens.unregister(userId, token) };
    },
  };
};
