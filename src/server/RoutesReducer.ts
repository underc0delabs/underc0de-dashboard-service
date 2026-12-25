import { Application } from "express"
import { DependencyManager } from "../dependencyManager.js"
import getUserRoutes from "../modules/users/infrastructure/routes/UserRoutes.js"
import getAdminUserRoutes from "../modules/adminUsers/infrastructure/routes/UserRoutes.js"
import getGestionRoutes from "../modules/gestion/infrastructure/GestionRoutes.js"
import getGestionCatalogosRoutes from "../modules/gestion/infrastructure/CatalogosRoutes.js"
import getGestionE3Routes from "../modules/gestion/infrastructure/GestionE3Routes.js"
import getUcdayTareasRoutes from "../modules/ucday/infrastructure/UcdayTareasRoutes.js"
import getIntelRoutes from "../modules/intel/infrastructure/IntelRoutes.js"
import getIntelMcpRoutes from "../modules/intel/infrastructure/mcp/McpRoutes.js"
import getGestionEventosRoutes from "../modules/gestion/infrastructure/GestionEventosRoutes.js"
import getUcdayRoutes from "../modules/ucday/infrastructure/UcdayRoutes.js"
import getMerchantRoutes from "../modules/merchants/infrastructure/routes/MerchantRoutes.js"
import getNotificationRoutes from "../modules/notifications/infrastructure/routes/NotificationRoutes.js"
import getPushNotificationRoutes from "../modules/pushNotifications/infrastructure/routes/PushNotificationRoutes.js"
import getSubscriptionPlanRoutes from "../modules/subscriptionPlan/infrastructure/routes/SubscriptionPlanRoutes.js"
import getPaymentRoutes from "../modules/payment/infrastructure/routes/PaymentRoutes.js"
import getEnvironmentRoutes from "../modules/environments/infrastructure/routes/EnvironmentRoutes.js"
import { CronRoutes } from "../routes/CronRoutes.js"
import getAdminMemberRoutes from "../modules/internalMembers/infrastructure/routes/AdminMemberRoutes.js"
import getPartnerL2Routes from "../modules/partnerL2/infrastructure/routes/PartnerL2Routes.js"
import getCategoryRoutes from "../modules/categories/infrastructure/routes/CategoryRoutes.js"
import getConnectionRoutes from "../modules/connections/infrastructure/routes/ConnectionRoutes.js"
import getMessagesRoutes from "../modules/messages/infrastructure/MessagesRoutes.js"
import getRaffleRoutes from "../modules/raffles/infrastructure/routes/RaffleRoutes.js"
import getBingoRoutes from "../modules/bingo/infrastructure/routes/BingoRoutes.js"
import getSocialAuthRoutes from "../modules/socialAuth/infrastructure/routes/SocialAuthRoutes.js"
import getEventRoutes from "../modules/events/infrastructure/routes/EventRoutes.js"
import getForumRoutes from "../modules/forum/infrastructure/routes/ForumRoutes.js"
import { ConnectRedirectRoute } from "../routes/ConnectRedirectRoute.js"
import { WellKnownRoutes } from "../routes/WellKnownRoutes.js"
import { PublicProfilePageRoute } from "../routes/PublicProfilePageRoute.js"
import getForumLibraryRoutes from "../modules/forumLibrary/infrastructure/routes/ForumLibraryRoutes.js"
import getForumBrowseRoutes from "../modules/forumBrowse/infrastructure/routes/ForumBrowseRoutes.js"
import getGamificationRoutes from "../modules/gamification/infrastructure/routes/GamificationRoutes.js"
import getChallengeRoutes from "../modules/challenges/infrastructure/ChallengeRoutes.js"
import { PublicShareRoutes } from "../routes/PublicShareRoutes.js"
import getReferralRoutes from "../modules/referrals/infrastructure/routes/ReferralRoutes.js"
import getDashboardRoutes from "../modules/dashboard/infrastructure/routes/DashboardRoutes.js"
import getWhatsappBotRoutes from "../modules/whatsappBot/infrastructure/WhatsappBotRoutes.js"
import getWalletRoutes from "../modules/wallet/infrastructure/routes/WalletRoutes.js"
import { CommunityStatsRoute } from "../routes/CommunityStatsRoute.js"
import { AppVersionRoute } from "../routes/AppVersionRoute.js"
import { ProSummaryRoute } from "../routes/ProSummaryRoute.js"
import { ProWhatsappGroupRoute } from "../routes/ProWhatsappGroupRoute.js"
import getFeedRoutes from "../modules/feed/infrastructure/FeedRoutes.js"
import getEmailCampaignRoutes, { UnsubscribeRoutes } from "../modules/emailCampaigns/infrastructure/EmailCampaignRoutes.js"

const prefix = '/api/v1'
const ReduceRouters = (app: Application, dependencyManager: DependencyManager) => {
    // Servidor MCP de Intelligence (POST /gestion/intel/mcp): primero de todo, con su propia
    // autenticación por token (no usa el JWT del panel ni el confinamiento de roles de gestión).
    app.use(prefix, getIntelMcpRoutes(dependencyManager))
    app.use(WellKnownRoutes())
    app.use(ConnectRedirectRoute(dependencyManager))
    app.use(UnsubscribeRoutes())
    app.use(PublicProfilePageRoute(dependencyManager))
    // Antes que users: /users/me/wallet* no debe caer en otras rutas de /users.
    app.use(prefix, getWalletRoutes(dependencyManager))
    app.use(PublicShareRoutes(dependencyManager))
    app.use(prefix, getUserRoutes(dependencyManager))
    app.use(prefix, getSocialAuthRoutes(dependencyManager))
    app.use(prefix, getAdminMemberRoutes(dependencyManager))
    app.use(prefix, getAdminUserRoutes(dependencyManager))
    // Gestión interna (staff, áreas…): roles Admin, GestionAdmin y Gestion.
    app.use(prefix, getGestionRoutes(dependencyManager))
    // Gestión: institutos, tipos de donación, proveedores, speakers y merchandising.
    app.use(prefix, getGestionCatalogosRoutes(dependencyManager))
    // Gestión: empresas, pasantes, pasantías, publicaciones y sus adjuntos (enlaces firmados).
    app.use(prefix, getGestionE3Routes(dependencyManager))
    // Underc0de Intelligence (/gestion/intel): roles Admin y GestionAdmin.
    app.use(prefix, getIntelRoutes(dependencyManager))
    // Gestión: eventos (los mismos de la app, con sus datos internos), calendario y tablero.
    app.use(prefix, getGestionEventosRoutes(dependencyManager))
    // Underc0de Day (antes underc0deday.com/backoffice): Admin, rol UcDay y cuentas con accesoUcday.
    app.use(prefix, getUcdayRoutes(dependencyManager))
    // Underc0de Day: tareas (kanban), base de conocimiento y asistente IA.
    app.use(prefix, getUcdayTareasRoutes(dependencyManager))
    app.use(prefix, getMerchantRoutes(dependencyManager))
    // Antes que pushNotifications: GET /notifications con token del panel cae al listado viejo.
    app.use(prefix, getNotificationRoutes(dependencyManager))
    app.use(prefix, getPushNotificationRoutes(dependencyManager))
    app.use(prefix, getSubscriptionPlanRoutes(dependencyManager))
    app.use(prefix, getPaymentRoutes(dependencyManager))
    app.use(prefix, getEnvironmentRoutes(dependencyManager))
    app.use(prefix, getCategoryRoutes(dependencyManager))
    app.use(prefix, getConnectionRoutes(dependencyManager))
    app.use(prefix, getMessagesRoutes(dependencyManager))
    app.use(prefix, getFeedRoutes(dependencyManager))
    app.use(prefix, getRaffleRoutes(dependencyManager))
    app.use(prefix, getReferralRoutes(dependencyManager))
    app.use(prefix, getBingoRoutes(dependencyManager))
    app.use(prefix, getEventRoutes(dependencyManager))
    app.use(prefix, getGamificationRoutes(dependencyManager))
    app.use(prefix, getChallengeRoutes(dependencyManager))
    app.use(prefix, getPartnerL2Routes(dependencyManager))
    app.use(prefix, CommunityStatsRoute(dependencyManager))
    app.use(prefix, AppVersionRoute())
    app.use(prefix, ProSummaryRoute())
    app.use(prefix, ProWhatsappGroupRoute(dependencyManager))
    app.use(prefix, getEmailCampaignRoutes(dependencyManager))
    app.use(prefix, getForumRoutes())
    app.use(prefix, getForumLibraryRoutes(dependencyManager))
    // Después de forumLibrary: /forum/topics/:id/status queda en su router.
    app.use(prefix, getForumBrowseRoutes(dependencyManager))
    app.use(prefix, getDashboardRoutes(dependencyManager))
    app.use(prefix, getWhatsappBotRoutes(dependencyManager))
    app.use(prefix + '/cron', CronRoutes(dependencyManager))
}

export default ReduceRouters
