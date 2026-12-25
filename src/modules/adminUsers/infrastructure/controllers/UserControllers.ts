import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { createHashMap } from "../../../../helpers/utils.js";
import { InvalidIdException } from "../../core/exceptions/InvalidIdException.js";
import { UserNotActiveException } from "../../core/exceptions/UserNotActiveException.js";
import { UserNotExistException } from "../../core/exceptions/UserNotExistException.js";
import { WrongCredentialsException } from "../../core/exceptions/WrongCredentialsException.js";
import { IAdminUserActions } from "../../core/actions/actionsProvider.js";
import { decryptJWT } from "../../../../helpers/decrypt-jwt.js";
import { AdminActor } from "../../core/domain/adminActor.js";
import { issueAdminToken } from "../../core/actions/LoginUserAction.js";
const name = 'Usuario'
const pronoun = 'o'
export const UserControllers = ({
    save,
    edit,
    remove,
    getAll,
    getOne,
    getById,
    login,
    getUsersMetrics
  }: IAdminUserActions) => {
    
  const errorResponses = createHashMap({
    [UserNotExistException.name]: (res:Response, error: Error) => ErrorResponse(res,error,404),
    [UserNotActiveException.name]: (res:Response, error: Error) => ErrorResponse(res,error,409),
    [WrongCredentialsException.name]:(res:Response, error: Error) => ErrorResponse(res,error,401),
    [InvalidIdException.name]:(res:Response, error: Error) => ErrorResponse(res,error,400),
  }, (res:Response, error: Error,) => ErrorResponse(res,error)) as any

  /** Actor del pedido: id, rol y permisos salen del token validado (jwtValidator), nunca del body. */
  const actorOf = (req: Request): AdminActor => {
    const auth = (req as any).auth as { id?: unknown; role?: unknown; permisos?: unknown } | undefined;
    return {
      id: String(auth?.id ?? ""),
      role: String(auth?.role ?? ""),
      // Leídos de la base por el jwtValidator en este request (Admin no los trae: tiene todo).
      permisos: Array.isArray(auth?.permisos) ? (auth!.permisos as string[]) : undefined,
    };
  };

  return {
    save(req: Request, res: Response) {
      const saveExecution = save.execute(req.body, actorOf(req))
      saveExecution.then(user => {
        const message=`${name} cread${pronoun} correctamente`
        SuccessResponse(res,201,message,user)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    edit(req: Request, res: Response) {
      edit.execute(req.body ?? {}, String(req.params.id), actorOf(req))
        .then(async (user: any) => {
          const message =`${name} editad${pronoun} correctamente`
          if (user?.passwordChangedBySelf) {
            // Cambiaste tu contraseña: los tokens viejos dejan de valer; esta sesión sigue con uno nuevo.
            const { passwordChangedBySelf, ...rest } = user
            const withHash: any = await getOne.execute({ id: rest.id }, true)
            const token = await issueAdminToken(withHash?.toJSON ? withHash.toJSON() : withHash)
            return SuccessResponse(res,200,message,{ ...rest, token })
          }
          SuccessResponse(res,200,message,user)
        }).catch(error => {
          errorResponses[error.name](res, error)
        })
    },
    remove(req: Request, res: Response) {
      const deleteExecution = remove.execute(String(req.params.id), actorOf(req))
      deleteExecution.then(user => {
        const message = `${name} eliminad${pronoun} correctamente`
        SuccessResponse(res, 200, message, user)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    get(req: Request, res: Response) {
      const getExecution = getAll.execute(req.query, actorOf(req))
      getExecution.then(({users, pagination}) => {
        const message = `${name}s obtenid${pronoun}s con exito`
        SuccessResponse(res,200,message,users,pagination)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    getById(req: Request, res: Response) {
      const getByIdExecution = getById.execute(String(req.params.id), actorOf(req))
      const message=`${name} obtenid${pronoun} con exito`
      getByIdExecution.then(user => {
        SuccessResponse(res,200,message,user)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    login(req: Request, res: Response) {
      const loginExecution = login.execute(req.body)
      const message = "Inicio de sesión exitoso"
      loginExecution.then(result => {
        SuccessResponse(res,200,message,result)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    getUsersMetrics(req: Request, res: Response) {
      const { data }: any = decryptJWT(req.headers.authorization as string);
      const getUsersMetricsExecution = getUsersMetrics.execute(data?.id as string)
      getUsersMetricsExecution.then(metrics => {
        SuccessResponse(res,200,"Métricas obtenidas correctamente",metrics)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    }
  }
}