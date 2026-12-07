import { Router } from 'express'
import { DependencyManager } from '../../../../dependencyManager.js'
import { IJwtValidator } from '../../../../middlewares/JwtValidator/core/IJwtValidator.js'
import { requireAdminRole } from "../../../../middlewares/RequireAdminRole.js";
import { getPaymentControllers } from '../controllers/controllersProvider.js'

const getPaymentRoutes = (dependencyManager: DependencyManager) => {
    const jwtValidator = getJwtValidator(dependencyManager)
    const {save, edit,remove,get, getById} = getPaymentControllers(dependencyManager)
    const paymentRouter = Router()
    const path = 'payments'

    paymentRouter.post(`/${path}`,[jwtValidator, requireAdminRole], save)
    paymentRouter.get(`/${path}`,[jwtValidator, requireAdminRole], get)
    paymentRouter.get(`/${path}/:id`,[jwtValidator, requireAdminRole], getById)
    paymentRouter.patch(`/${path}/:id`,[jwtValidator, requireAdminRole], edit)
    paymentRouter.delete(`/${path}/:id`,[jwtValidator, requireAdminRole], remove)

    return paymentRouter
}
const getJwtValidator = (dependencyManager: DependencyManager) => {
    return dependencyManager.resolve('jwtValidator') as IJwtValidator
}

export default getPaymentRoutes

