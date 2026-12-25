import { Router } from 'express'
import { DependencyManager } from '../../../../dependencyManager.js'
import { IJwtValidator } from '../../../../middlewares/JwtValidator/core/IJwtValidator.js'
import { requirePanelAccess } from "../../../../middlewares/RequirePanelAccess.js";
import { requireDashboardUser } from "../../../../middlewares/RequireDashboardUser.js";
import { getPushNotificationControllers } from '../controllers/controllersProvider.js'

const getPushNotificationRoutes = (dependencyManager: DependencyManager) => {
    const jwtValidator = getJwtValidator(dependencyManager)
    const {save, edit,remove,get, getById} = getPushNotificationControllers(dependencyManager)
    const pushNotificationRouter = Router()
    const path = 'notifications'

    pushNotificationRouter.post(`/${path}`,[jwtValidator, requirePanelAccess], save)
    pushNotificationRouter.get(`/${path}`,[jwtValidator, requireDashboardUser], get)
    pushNotificationRouter.get(`/${path}/:id`,[jwtValidator, requireDashboardUser], getById)
    pushNotificationRouter.patch(`/${path}/:id`,[jwtValidator, requirePanelAccess], edit)
    pushNotificationRouter.delete(`/${path}/:id`,[jwtValidator, requirePanelAccess], remove)

    return pushNotificationRouter
}
const getJwtValidator = (dependencyManager: DependencyManager) => {
    return dependencyManager.resolve('jwtValidator') as IJwtValidator
}

export default getPushNotificationRoutes

