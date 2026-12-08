import { DependencyManager } from "../../../../dependencyManager.js"
import { getPushNotificationActions } from "../../core/actions/actionsProvider.js"
import { IPushNotificationRepository } from "../../core/repository/IPushNotificationRepository.js"
import { PushNotificationControllers } from "./PushNotificationControllers.js"
import type { INotificationDispatcher } from "../../../notifications/core/NotificationDispatcher.js"


export const getPushNotificationControllers = (dependencyManager: DependencyManager) => {
    const PushNotificationRepository = getPushNotificationRepository(dependencyManager)
    const dispatcher = dependencyManager.resolve('notificationDispatcher') as INotificationDispatcher
    const PushNotificationActions= getPushNotificationActions(PushNotificationRepository, dispatcher)
    return PushNotificationControllers(PushNotificationActions)
}

const getPushNotificationRepository = (dependencyManager: DependencyManager) => {
    return dependencyManager.resolve('pushNotificationRepository') as IPushNotificationRepository
}
