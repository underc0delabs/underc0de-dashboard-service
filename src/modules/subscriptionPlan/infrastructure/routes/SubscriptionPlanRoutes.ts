import { Router } from 'express'
import { DependencyManager } from '../../../../dependencyManager.js'
import { IJwtValidator } from '../../../../middlewares/JwtValidator/core/IJwtValidator.js'
import { requireAdmin } from '../../../../middlewares/RequireAdmin.js'
import { validateMercadoPagoWebhook } from '../../../../middlewares/MercadoPagoWebhookValidator/validateMercadoPagoWebhook.js'
import { getSubscriptionPlanControllers } from '../controllers/controllersProvider.js'
import { createSimpleWindowRateLimiter } from '../../../../middlewares/simpleApiRateLimiter.js'
import { clientIp } from '../../../../middlewares/clientIp.js'

const getSubscriptionPlanRoutes = (dependencyManager: DependencyManager) => {
    const jwtValidator = getJwtValidator(dependencyManager)
    const {createSubscription, get, syncMercadoPago, confirmSubscription, subscriptionSuccess, handleWebhook, refreshSubscriptionStatus, cancelUserSubscription, verifyAppleSubscription, restoreAppleSubscription, appleNotifications} = getSubscriptionPlanControllers(dependencyManager)
    const subscriptionPlanRouter = Router()
    const path = 'subscription-plans'

    // Público: lo llama Apple. Solo actúa con payloads firmados por Apple (ver HandleAppleNotificationAction).
    const appleNotificationsLimiter = createSimpleWindowRateLimiter({
        windowMs: 60_000,
        max: 120,
        key: (req) => `${clientIp(req)}|apple-notifications`,
    })

    subscriptionPlanRouter.get(`/subscriptions/success`, subscriptionSuccess)
    subscriptionPlanRouter.post(`/subscriptions/apple/notifications`, [appleNotificationsLimiter], appleNotifications)
    subscriptionPlanRouter.post(`/subscriptions/apple/verify`, [jwtValidator], verifyAppleSubscription)
    subscriptionPlanRouter.post(`/subscriptions/apple/restore`, [jwtValidator], restoreAppleSubscription)
    subscriptionPlanRouter.post(`/subscriptions/create`, [jwtValidator], createSubscription)
    subscriptionPlanRouter.post(`/subscriptions/cancel`, [jwtValidator], cancelUserSubscription)
    subscriptionPlanRouter.get(`/${path}`,[jwtValidator, requireAdmin], get)
    subscriptionPlanRouter.get(`/${path}/sync-mercadopago`, [jwtValidator, requireAdmin], syncMercadoPago)
    subscriptionPlanRouter.post(`/subscriptions/confirm`, [validateMercadoPagoWebhook], confirmSubscription)
    subscriptionPlanRouter.post(`/subscriptions/refresh-status`, [jwtValidator], refreshSubscriptionStatus)
    subscriptionPlanRouter.post(`/webhook/mercadopago`, [validateMercadoPagoWebhook], handleWebhook)

    return subscriptionPlanRouter
}
const getJwtValidator = (dependencyManager: DependencyManager) => {
    return dependencyManager.resolve('jwtValidator') as IJwtValidator
}

export default getSubscriptionPlanRoutes

