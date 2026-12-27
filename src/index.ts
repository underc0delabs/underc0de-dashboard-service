import "./polyfills.js";
import { Application } from "express";
import { DependencyManager } from "./dependencyManager.js";
import MiddlewaresInitializer from "./middlewares/MidlewaresInitalizer.js";
import ModulesInitializer from "./modules/ModulesInitializer.js";
import ConnectToDatabase from "./server/DbConnection.js";
import ConfigureServerMiddlewares from "./server/MiddlewaresConfig.js";
import ReduceRouters from "./server/RoutesReducer.js";
import InitializeServer, { StartServer } from "./server/ServerInitializer.js";
import ServicesInitializer from "./services/ServicesInitalizer.js";
import { startMercadoPagoSyncCron } from "./jobs/mercadoPagoSync.cron.js";
import { startAppleSubscriptionExpiryCron } from "./jobs/appleSubscriptionExpiry.cron.js";
import { startRafflesSyncCron } from "./jobs/rafflesSync.cron.js";
import { startGamificationBadgesCron } from "./jobs/gamificationBadges.cron.js";
import { startForumProGroupCron } from "./jobs/forumProGroup.cron.js";
import type { IUserRepository } from "./modules/users/core/repository/IMongoUserRepository.js";
import { startNotificationsCron } from "./jobs/notifications.cron.js";
import { startForumReplyPushCron } from "./jobs/forumReplies.cron.js";
import { startEmailCampaignsCron } from "./jobs/emailCampaigns.cron.js";
import { startProCheckoutReminderCron } from "./jobs/proCheckoutReminder.cron.js";
import { startPrivateMessagePushCron } from "./jobs/privateMessages.cron.js";
import { startFriendBirthdayPushCron } from "./jobs/friendBirthdays.cron.js";
import { startUnderc0deBirthdayPushCron } from "./jobs/underc0deBirthday.cron.js"
import { startFeedUploadsCleanupCron } from "./jobs/feedUploadsCleanup.cron.js";
import "./modules/modelsRelations.js";
import { initializeFirebaseAdmin } from "./services/pushNotificationService/service/firebaseAdmin.js";


try {
    const dependencyManager = new DependencyManager()

    if (process.env.FIREBASE_DISABLED !== "true") {
        try {
            initializeFirebaseAdmin();
        } catch (error) {
            console.error("Error al inicializar Firebase Admin:", error instanceof Error ? error.message : error);
        }
    }

    const app:Application = InitializeServer()
    ConnectToDatabase()
    ConfigureServerMiddlewares(app)

    ServicesInitializer(dependencyManager)
    ModulesInitializer(dependencyManager)
    MiddlewaresInitializer(dependencyManager)
    ReduceRouters(app,dependencyManager)
    startMercadoPagoSyncCron(dependencyManager)
    startAppleSubscriptionExpiryCron(dependencyManager)
    startRafflesSyncCron(dependencyManager)
    startGamificationBadgesCron(dependencyManager)
    startForumProGroupCron(dependencyManager.resolve("userRepository") as IUserRepository)
    startNotificationsCron(dependencyManager)
    startForumReplyPushCron(dependencyManager)
    startEmailCampaignsCron()
    startProCheckoutReminderCron(dependencyManager)
    startPrivateMessagePushCron(dependencyManager)
    startFriendBirthdayPushCron(dependencyManager)
    startUnderc0deBirthdayPushCron(dependencyManager)
    startFeedUploadsCleanupCron()

    app.get("/health", (_req, res) => res.status(200).send("ok"))
    StartServer(app)
} catch (error) {
    console.error('Error fatal al inicializar el servidor:', error instanceof Error ? error.message : error)
    process.exit(1)
}
