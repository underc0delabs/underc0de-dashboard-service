import { ownAccountIdForForumLookup } from "../../../../helpers/ownAccountLookup.js";
import { cumplesConStaff, esStaffDeUsuario, marcarStaff } from "../../../gestion/infrastructure/staffDeUsuarios.js";
import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { createHashMap } from "../../../../helpers/utils.js";
import { IUserActions } from "../../core/actions/actionsProvider.js";
import { InvalidIdException } from "../../core/exceptions/InvalidIdException.js";
import { UserNotActiveException } from "../../core/exceptions/UserNotActiveException.js";
import { UserNotExistException } from "../../core/exceptions/UserNotExistException.js";
import { WrongCredentialsException } from "../../core/exceptions/WrongCredentialsException.js";
import {
  canSeePrivateProfile,
  toPublicUserProfile,
} from "../../core/domain/publicUserProfile.js";
/**
 * Solo en la respuesta del propio usuario (o del panel): `esStaff` le pone el
 * distintivo STAFF a su credencial. Al perfil público de otro no se agrega.
 */
const conEsStaff = async <T extends { id?: unknown }>(user: T): Promise<T & { esStaff: boolean }> => ({
  ...user,
  esStaff: user?.id != null ? await esStaffDeUsuario(user.id) : false,
});

const name = "Usuario";
const pronoun = "o";

export const UserControllers = ({
  save,
  edit,
  remove,
  getAll,
  getUsersBirthdays,
  getById,
  login,
  refreshToken,
  saveFcmToken,
  getMetrics,
  getByUsername,
  getCurrentUser,
  linkSubscription,
  reconcileMercadoPagoUser,
  uploadAvatar,
  deactivateAccount,
}: IUserActions) => {
  const errorResponses = createHashMap(
    {
      [UserNotExistException.name]: (res: Response, error: Error) =>
        ErrorResponse(res, error, 404),
      [UserNotActiveException.name]: (res: Response, error: Error) =>
        ErrorResponse(res, error, 409),
      [WrongCredentialsException.name]: (res: Response, error: Error) =>
        ErrorResponse(res, error, 401),
      [InvalidIdException.name]: (res: Response, error: Error) =>
        ErrorResponse(res, error, 400),
    },
    (res: Response, error: Error) => ErrorResponse(res, error)
  ) as any;
  return {
    save(req: Request, res: Response) {
      if ((req as any).auth?.isDashboardUser) {
        // Desde el panel se crean miembros con POST /admin/members/provision.
        return res.status(400).json({
          status: 400,
          success: false,
          msg: "Desde el panel usá Alta miembro (POST /admin/members/provision)",
          code: ERROR_CODES.USR_CREATE_FROM_PANEL,
          result: null,
        });
      }
      const saveExecution = save.execute(req.body, req);
      saveExecution
        .then((user) => {
          const message = `${name} cread${pronoun} correctamente`;
          SuccessResponse(res, 201, message, user);
        })
        .catch((error) => {
          errorResponses[error.name](res, error);
        });
    },
    edit(req: Request, res: Response) {
      const auth = (req as any).auth as
        | { isAdmin?: boolean; isDashboardUser?: boolean }
        | undefined;
      const isAdminEdit = Boolean(auth?.isAdmin || auth?.isDashboardUser);
      const editExecution = edit.execute(req.body, req.params.id, {
        isAdminEdit,
      });
      editExecution
        .then((user) => {
          const message = `${name} editad${pronoun} correctamente`;
          SuccessResponse(res, 200, message, user);
        })
        .catch((error) => {
          errorResponses[error.name](res, error);
        });
    },
    remove(req: Request, res: Response) {
      const deleteExecution = remove.execute(req.params.id);
      deleteExecution
        .then((user) => {
          const message = `${name} eliminad${pronoun} correctamente`;
          SuccessResponse(res, 200, message, user);
        })
        .catch((error) => {
          errorResponses[error.name](res, error);
        });
    },
    get(req: Request, res: Response) {
      const getExecution = getAll.execute(req.query);
      getExecution
        .then(({ users, pagination }) => {
          const message = `${name}s obtenid${pronoun}s con exito`;
          SuccessResponse(res, 200, message, users, pagination);
        })
        .catch((error) => {
          errorResponses[error.name](res, error);
        });
    },
    getUsersBirthdays(_req: Request, res: Response) {
      getUsersBirthdays
        .execute()
        // esStaff/staffId/fuente en cada item, más el staff activo que no figura como miembro.
        .then((list) => cumplesConStaff(list))
        .then((birthdays) => {
          SuccessResponse(
            res,
            200,
            "Cumpleaños de usuarios obtenidos",
            birthdays,
          );
        })
        .catch((error) => {
          errorResponses[error.name]?.(res, error) ?? ErrorResponse(res, error);
        });
    },
    getById(req: Request, res: Response) {
      const getByIdExecution = getById.execute(req.params.id);
      const message = `${name} obtenid${pronoun} con exito`;
      getByIdExecution
        .then(async (user) => {
          // En el panel, si la cuenta es de alguien del staff de la gestión (solo el id del staff).
          if (user && (req as any).auth?.isDashboardUser === true) {
            const plain = typeof (user as any).toJSON === "function" ? (user as any).toJSON() : user;
            [user] = await marcarStaff([plain]);
          }
          SuccessResponse(res, 200, message, user);
        })
        .catch((error) => {
          errorResponses[error.name](res, error);
        });
    },
    login(req: Request, res: Response) {
      const loginExecution = login.execute(req.body);
      const message = "Inicio de sesión exitoso";
      loginExecution
        .then((result) => {
          SuccessResponse(res, 200, message, result);
        })
        .catch((error) => {
          errorResponses[error.name](res, error);
        });
    },
    refreshToken(req: Request, res: Response) {
      refreshToken
        .execute(req.body)
        .then((result) => {
          SuccessResponse(res, 200, "Token renovado", result);
        })
        .catch((error) => {
          ErrorResponse(res, error instanceof Error ? error : new Error("Refresh token no válido o expirado"), 401);
        });
    },
    removeFcmToken(req: Request, res: Response) {
      const auth = (req as any).auth as { id: string; isDashboardUser?: boolean } | undefined;
      // Los ids del panel son de AdminUsers: nunca tocan tokens de Users.
      if (!auth?.id || auth.isDashboardUser) {
        return ErrorResponse(res, new Error("No autorizado"), 401);
      }
      saveFcmToken
        .remove({ token: req.body?.token, userId: auth.id })
        .then((result) => SuccessResponse(res, 200, "Token de notificaciones quitado", result))
        .catch((error) => errorResponses[error.name](res, error));
    },
    saveFcmToken(req: Request, res: Response) {
      const auth = (req as any).auth as { id: string; isDashboardUser?: boolean } | undefined;
      if (!auth?.id || auth.isDashboardUser) {
        return ErrorResponse(res, new Error("No autorizado"), 401);
      }
      const body = { ...req.body, userId: auth.id };
      const saveFcmTokenExecution = saveFcmToken.execute(body);
      saveFcmTokenExecution
        .then((user) => {
          const message = `${name} fcm token guardado correctamente`;
          SuccessResponse(res, 200, message, user);
        })
        .catch((error) => {
          errorResponses[error.name](res, error);
        });
    },
    getMetrics(req: Request, res: Response) {
      const getMetricsExecution = getMetrics.execute();
      getMetricsExecution
        .then((metrics) => {
          SuccessResponse(
            res,
            200,
            "Métricas obtenidas correctamente",
            metrics
          );
        })
        .catch((error) => {
          errorResponses[error.name](res, error);
        });
    },
    async getByUsername(req: Request, res: Response) {
      const auth0 = (req as any).auth;
      // La app busca su propia cuenta por su nombre del foro: si el token ya la
      // resolvió (vínculo por id_member), se devuelve esa, aunque otra cuenta de la
      // app tenga ese username.
      const ownFirst = ownAccountIdForForumLookup(auth0, req.params.username);
      if (ownFirst) {
        try {
          const own = await getCurrentUser.execute(ownFirst);
          if (own) return SuccessResponse(res, 200, "Usuario obtenido correctamente", await conEsStaff(own));
        } catch {
          // sigue con la búsqueda normal
        }
      }
      // ?email= solo para el panel: para cualquier otro era un oráculo email → cuenta.
      const emailQ = auth0?.isDashboardUser ? req.query.email : undefined;
      const email =
        typeof emailQ === "string"
          ? emailQ
          : Array.isArray(emailQ) && typeof emailQ[0] === "string"
            ? emailQ[0]
            : undefined;
      const getByUsernameExecution = getByUsername.execute(
        req.params.username,
        email ? { email } : undefined
      );
      const message = "Usuario obtenido correctamente";
      getByUsernameExecution
        .then(async (user: any) => {
          const auth = (req as any).auth;
          SuccessResponse(
            res,
            200,
            message,
            canSeePrivateProfile(auth, user) ? await conEsStaff(user) : toPublicUserProfile(user),
          );
        })
        .catch(async (error: any) => {
          // La cuenta propia puede tener otro username que el nombre del foro
          // (mismo email): sin esto la app quedaba trabada en el alta.
          const ownId =
            error?.name === UserNotExistException.name
              ? ownAccountIdForForumLookup((req as any).auth, req.params.username)
              : null;
          if (ownId) {
            try {
              const own = await getCurrentUser.execute(ownId);
              if (own) {
                console.warn(
                  `[GetUserByUsername] '${req.params.username}' no existe; se devuelve la cuenta propia id=${ownId} (mismo email del foro)`,
                );
                return SuccessResponse(res, 200, message, await conEsStaff(own));
              }
            } catch {
              // sigue con el 404 original
            }
          }
          const known = [UserNotExistException.name, UserNotActiveException.name, WrongCredentialsException.name, InvalidIdException.name];
          if (!known.includes(error?.name)) {
            console.error("[GetUserByUsername]", error?.message ?? error, error?.stack);
          }
          errorResponses[error.name](res, error);
        });
    },
    getMe(req: Request, res: Response) {
      const auth = (req as any).auth as { id: string } | undefined;
      if (!auth?.id) {
        return ErrorResponse(res, new Error("No autorizado"), 401);
      }
      const getMeExecution = getCurrentUser.execute(auth.id);
      const message = "Usuario obtenido correctamente";
      getMeExecution
        .then(async (user: any) => {
          SuccessResponse(res, 200, message, await conEsStaff(user));
        })
        .catch((error: any) => {
          errorResponses[error.name](res, error);
        });
    },
    linkSubscription(req: Request, res: Response) {
      const auth = (req as any).auth as { id: string } | undefined;
      if (!auth?.id) {
        return ErrorResponse(res, new Error("No autorizado"), 401);
      }
      const body = req.body as { suscriptionCode?: string; email?: string };
      const linkSubscriptionExecution = linkSubscription.execute({
        suscriptionCode: String(body.suscriptionCode ?? ""),
        email: body.email,
        userId: auth.id,
      });
      linkSubscriptionExecution
        .then((result) => {
          const message = `${name} subscripción vinculada correctamente`;
          SuccessResponse(res, 200, message, result);
        })
        .catch((error) => {
          // Los errores de vinculación traen su status (400/401/404); solo lo inesperado es 500.
          ErrorResponse(res, error, (error as any)?.status ?? 500);
        });
    },
    reconcileMercadoPagoForUser(req: Request, res: Response) {
      reconcileMercadoPagoUser
        .execute(req.params.id)
        .then((result) => {
          if (!result.ok) {
            return ErrorResponse(
              res,
              new Error(result.message) as Error,
              result.status
            );
          }
          SuccessResponse(
            res,
            200,
            "Usuario reconciliado con MercadoPago",
            result
          );
        })
        .catch((error) => {
          ErrorResponse(
            res,
            error instanceof Error ? error : new Error(String(error)),
            502
          );
        });
    },
    uploadAvatar(req: Request, res: Response) {
      const file = (req as { file?: Express.Multer.File }).file;
      uploadAvatar
        .execute(req.params.id, file)
        .then((result) => {
          SuccessResponse(res, 200, "Avatar actualizado correctamente", result);
        })
        .catch((error) => {
          if (error instanceof Error && error.message.includes("No se recibió")) {
            return ErrorResponse(res, error, 400);
          }
          errorResponses[error?.name]
            ? errorResponses[error.name](res, error)
            : ErrorResponse(
                res,
                error instanceof Error ? error : new Error(String(error)),
              );
        });
    },
    deactivateAccount(req: Request, res: Response) {
      deactivateAccount
        .execute(req.params.id)
        .then((result) => {
          SuccessResponse(
            res,
            200,
            "Cuenta desactivada correctamente",
            result,
          );
        })
        .catch((error) => {
          errorResponses[error?.name]
            ? errorResponses[error.name](res, error)
            : ErrorResponse(
                res,
                error instanceof Error ? error : new Error(String(error)),
              );
        });
    },
  };
};
