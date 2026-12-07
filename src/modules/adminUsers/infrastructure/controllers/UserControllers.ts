import { Request, Response } from "express";
import { ErrorResponse, SuccessResponse } from "../../../../helpers/api.js";
import { createHashMap } from "../../../../helpers/utils.js";
import { InvalidIdException } from "../../core/exceptions/InvalidIdException.js";
import { UserNotActiveException } from "../../core/exceptions/UserNotActiveException.js";
import { UserNotExistException } from "../../core/exceptions/UserNotExistException.js";
import { WrongCredentialsException } from "../../core/exceptions/WrongCredentialsException.js";
import { IAdminUserActions } from "../../core/actions/actionsProvider.js";
import { decryptJWT } from "../../../../helpers/decrypt-jwt.js";
const name = 'Usuario'
const pronoun = 'o'
export const UserControllers = ({
    save,
    edit,
    remove,
    getAll,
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

  return {
    save(req: Request, res: Response) {
      const saveExecution = save.execute(req.body)
      saveExecution.then(user => {
        const message=`${name} cread${pronoun} correctamente`
        SuccessResponse(res,201,message,user)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    edit(req: Request, res: Response) {
      const auth = (req as any).auth as { role?: string } | undefined;
      const b = req.body ?? {};
      const allowed =
        auth?.role === "admin"
          ? ["name", "email", "password", "role", "status"]
          : ["name", "password"]; // Editor editando su propio perfil (ver requireAdminRoleOrSelf)
      const body: any = {};
      for (const k of allowed) if (b[k] !== undefined) body[k] = b[k];
      const editExecution = edit.execute(body, req.params.id)
      editExecution.then(user => {
        const message =`${name} editad${pronoun} correctamente`
        SuccessResponse(res,200,message,user)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    remove(req: Request, res: Response) {
      const deleteExecution = remove.execute(req.params.id)
      deleteExecution.then(user => {
        const message = `${name} eliminad${pronoun} correctamente`
        SuccessResponse(res, 200, message, user)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    get(req: Request, res: Response) {
      const getExecution = getAll.execute(req.query)
      getExecution.then(({users, pagination}) => {
        const message = `${name}s obtenid${pronoun}s con exito`
        SuccessResponse(res,200,message,users,pagination)
      }).catch(error => {
        errorResponses[error.name](res, error)
      })
    },
    getById(req: Request, res: Response) {
      const getByIdExecution = getById.execute(req.params.id)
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