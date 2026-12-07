import { Router } from 'express'
import { DependencyManager } from '../../../../dependencyManager.js'
import { IJwtValidator } from '../../../../middlewares/JwtValidator/core/IJwtValidator.js'
import { requireAdminRole } from "../../../../middlewares/RequireAdminRole.js";
import { requireDashboardUser } from "../../../../middlewares/RequireDashboardUser.js";
import { getPushNotificationControllers } from '../controllers/controllersProvider.js'

const getPushNotificationRoutes = (dependencyManager: DependencyManager) => {
    const jwtValidator = getJwtValidator(dependencyManager)
    const {save, edit,remove,get, getById} = getPushNotificationControllers(dependencyManager)
    const pushNotificationRouter = Router()
    const path = 'notifications'

    pushNotificationRouter.post(`/${path}`,[jwtValidator, requireAdminRole], save)
    pushNotificationRouter.get(`/${path}`,[jwtValidator, requireDashboardUser], get)
    pushNotificationRouter.get(`/${path}/:id`,[jwtValidator, requireDashboardUser], getById)
    pushNotificationRouter.patch(`/${path}/:id`,[jwtValidator, requireAdminRole], edit)
    pushNotificationRouter.delete(`/${path}/:id`,[jwtValidator, requireAdminRole], remove)

    return pushNotificationRouter
}
const getJwtValidator = (dependencyManager: DependencyManager) => {
    return dependencyManager.resolve('jwtValidator') as IJwtValidator
}

export default getPushNotificationRoutes

