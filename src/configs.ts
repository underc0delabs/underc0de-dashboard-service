import dotenv from 'dotenv';
import path from 'path';

import { parsePartnerApiKeyTableFromEnv } from './helpers/partnerIntegrationAuth.js';

// Cargar .env.local en desarrollo, .env en producción
const envFile = process.env.NODE_ENV === 'production' ? '.env' : '.env.local';
const result = dotenv.config({ path: path.resolve(process.cwd(), envFile), override: true });

if (result.error) {
    dotenv.config({ override: true });
}

const isTrue = (value: string | undefined): boolean =>
    ['1', 'true', 'yes', 'on'].includes(String(value ?? '').trim().toLowerCase());

const csv = (value: string | undefined): string[] =>
    String(value ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

const configs = {
    api: {
        port: process.env.PORT,
        uri: process.env.URI,
        default_page_count: process.env.DEFAULT_PAGE_COUNT,
        prefix: process.env.API_PREFIX || "/api/v1",
    },
    db: {
        database: process.env.DB_NAME,
        username: process.env.DB_USERNAME,
        password: process.env.DB_PASSWORD,
        host: process.env.DB_HOST || 'localhost',
        url: process.env.DB_HOST || 'localhost',
        port: process.env.DB_PORT,
    },
    secret_key: process.env.SECRETPRIVATEKEY,
    google_client_id: process.env.GOOGLE_CLIENT_ID?.trim() || null,
    /**
     * Login con Google / Apple en la app (apagado por defecto). Cada proveedor
     * se habilita solo si además tiene sus audiencias configuradas.
     */
    sso: {
        google_enabled: isTrue(process.env.SSO_GOOGLE_ENABLED),
        /** Client IDs de OAuth aceptados como audiencia (web, iOS, Android), separados por coma. */
        google_client_ids: csv(process.env.GOOGLE_SIGNIN_CLIENT_IDS),
        apple_enabled: isTrue(process.env.SSO_APPLE_ENABLED),
        /** Bundle ID de la app iOS (y Service ID si se usa web), separados por coma. */
        apple_audiences: csv(process.env.APPLE_SIGNIN_AUDIENCES),
        /** Vida del token del foro que se emite al entrar con Google/Apple. */
        forum_token_ttl_days: Number(process.env.SSO_FORUM_TOKEN_TTL_DAYS) || 180,
        /**
         * Fecha (ISO) desde la que el foro registra con activación por email
         * (registration_method = 1). Las altas web desde esa fecha cuentan como
         * email probado. Vacío (hoy): ninguna; se vinculan con contraseña.
         */
        forum_email_verified_since: (() => {
            const raw = process.env.SSO_FORUM_EMAIL_VERIFIED_SINCE?.trim();
            const ms = raw ? Date.parse(raw) : NaN;
            return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
        })(),
    },
    app_auth_secret: process.env.APP_AUTH_SECRET?.trim() || null,
    forum_jwt_secret: process.env.FORUM_JWT_SECRET || process.env.SMF_JWT_SECRET,
    forum_api_url: process.env.FORUM_API_URL || 'https://underc0de.org/foro/extern/api.php',
    access_token_expires_seconds: Number(process.env.ACCESS_TOKEN_EXPIRES_IN) || 900,
    refresh_token_expires_days: Number(process.env.REFRESH_TOKEN_EXPIRES_DAYS) || 7,
    env: process.env.NODE_ENV || 'development',
    /** Integración servidor L2 Memories ↔ foro (rutas /integrations/l2 cuando está habilitada). */
    l2_partner_integration_enabled:
        process.env.L2_PARTNER_INTEGRATION_ENABLED !== 'false' &&
        process.env.L2_PARTNER_INTEGRATION_ENABLED !== '0',
    l2_partner_integration_secret:
        process.env.L2_PARTNER_INTEGRATION_SECRET?.trim() || null,
    /** Acción opcional api.php ej. usernameExists — si falta, forumMemberExists será null */
    forum_api_username_lookup_action:
        process.env.FORUM_API_USERNAME_LOOKUP_ACTION?.trim() || null,

    /**
     * API keys por proyecto consumidor (JSON). Ej: {"l2memories":"uuid-secreto"}
     * Si está vacío, modo legacy con solo `l2_partner_integration_secret`.
     */
    partner_api_keys_json:
        parsePartnerApiKeyTableFromEnv(process.env.L2_PARTNER_API_KEYS),
}

export default configs
