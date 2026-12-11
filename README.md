# Underc0de Dashboard Service

Servicio backend para el dashboard de Underc0de.

## Requisitos Previos

- Node.js (v18 o superior)
- Docker y Docker Compose
- npm o yarn

## Configuración Inicial

### 1. Variables de Entorno

Crea un archivo `.env` en la raíz del proyecto con las siguientes variables:

```env
# Server Configuration
PORT=3002
URI=http://localhost:3002
NODE_ENV=development
API_PREFIX=/api/v1
DEFAULT_PAGE_COUNT=10

# Database Configuration
DB_HOST=localhost
DB_PORT=5433
DB_NAME=underc0deDashboard
DB_USERNAME=postgres
DB_PASSWORD=postgres
DB_SSL=false

# Security
SECRETPRIVATEKEY=your-secret-key-here-change-in-production

# Opcional — integración L2 Memories ↔ foro (servidor-a-servidor). Ver docs/partner-l2-forum-integration.md
# L2_PARTNER_INTEGRATION_ENABLED=true
# Recomendado: API keys por proyecto (ej. solo l2memories)
# L2_PARTNER_API_KEYS={"l2memories":"generar-uuid-u-opaque-largo"}
# Alternativa legacy (un solo secreto sin JSON):
# L2_PARTNER_INTEGRATION_SECRET=generar-seguro-local
# FORUM_API_USERNAME_LOOKUP_ACTION=nombre-accion-php-si-aplica
```

### 2. Instalar Dependencias

```bash
npm install
```

## Base de Datos con Docker

Hay dos formas de trabajar en local:

### Opción A — Todo en Docker (API + PostgreSQL)

1. Creá el archivo de entorno para Docker:

```bash
cp .env.docker.example .env.docker
```

2. Levantá el stack (PostgreSQL, migraciones y API):

```bash
npm run docker:up
```

Esto levanta:
- **PostgreSQL** en `localhost:5433`
- **Migraciones** (una vez por `up`)
- **API** en `http://localhost:3002` (`/health`, `/api/v1/...`)

Los uploads de sorteos/comercios se persisten en el volumen `uploads_data`.

```bash
# Ver logs de la API
npm run docker:logs

# Detener todo
npm run docker:down

# Reconstruir imagen tras cambios en el código
docker compose up -d --build
```

### Opción B — Solo PostgreSQL en Docker (API con `npm run dev`)

Si preferís hot-reload en el host:

```bash
npm run docker:db:up
npm run migrate:up
npm run dev
```

Usá `.env.local` con `DB_HOST=localhost` y `DB_PORT=5433` (como en la sección de variables de entorno).

### Otros comandos útiles de Docker

```bash
# Solo base de datos (alias)
npm run docker:db:logs
npm run docker:db:down

# Reiniciar API en Docker
npm run docker:restart
```

### Verificar que los servicios están corriendo

```bash
docker compose ps
curl http://localhost:3002/health
```

Deberías ver `underc0de-postgresql` y `underc0de-api` en ejecución (opción A).

## Ejecutar la Aplicación

### Modo Desarrollo

```bash
npm run dev
```

La aplicación se ejecutará en `http://localhost:3002` (o el puerto configurado en `.env`).

## Migraciones

### Ejecutar migraciones

```bash
npm run migrate:up
```

Este comando ejecutará todas las migraciones pendientes y creará las tablas en la base de datos.

### Crear una nueva migración

```bash
npm run migrate:create nombre-de-la-migracion
```

### Ver estado de migraciones

```bash
npm run migrate:status
```

### Revertir última migración

```bash
npm run migrate:down
```

### Revertir todas las migraciones

```bash
npm run migrate:down_all
```

## Seeds (Datos Iniciales)

### Ejecutar todos los seeds

```bash
npm run seed:up
```

Este comando ejecutará todos los seeds y creará datos iniciales (como el usuario administrador por defecto).

### Crear un nuevo seed

```bash
npm run seed:create nombre-del-seed
```

### Revertir último seed

```bash
npm run seed:down
```

### Revertir todos los seeds

```bash
npm run seed:down_all
```

### Usuario Administrador por Defecto

Después de ejecutar los seeds, tendrás un usuario administrador con las siguientes credenciales:
- **Email**: `admin@underc0de.com`
- **Password**: `admin123`

**⚠️ IMPORTANTE**: Cambia estas credenciales en producción.

## Estructura del Proyecto

```
src/
├── configs.ts              # Configuración de la aplicación
├── index.ts                # Punto de entrada
├── server/
│   ├── DbConnection.ts     # Conexión a la base de datos
│   ├── ServerInitializer.ts
│   └── RoutesReducer.ts
├── modules/                # Módulos de la aplicación
│   ├── users/             # Módulo de usuarios
│   └── adminUsers/        # Módulo de administradores
└── middlewares/           # Middlewares de Express
```

## Suscripción Pro (MercadoPago)

### Variables de entorno requeridas

- **MP_ACCESS_TOKEN**: Token de acceso de MercadoPago (producción o sandbox)
- **MP_BACK_URL**: URL donde MP redirige al usuario tras el pago (ej. `https://underc0de.net/success`). La app móvil detecta esta redirección en el WebView.
- **MP_WEBHOOK_URL**: URL pública donde MercadoPago notifica pagos en tiempo real. Debe ser `https://<tu-dominio>/api/v1/webhook/mercadopago`. Configurala también en el panel de MercadoPago.
- **MERCADO_PAGO_COLLECTOR_EMAIL**: Email del vendedor (usuarios con este email reciben Pro sin pagar)
- **MERCADO_PAGO_PRICE**: Precio de la suscripción (o configurar en Environments)

### Flujo de activación Pro

1. **Creación**: La app llama `POST /subscriptions/create` → backend crea preapproval en MP y devuelve `init_point`.
2. **Pago**: Usuario paga en checkout MP (WebView). MP redirige a `MP_BACK_URL`.
3. **Activación en tiempo real**: MP envía POST a `MP_WEBHOOK_URL` → backend actualiza suscripción y marca usuario como Pro.
4. **Marcado como Pro**: Cuando el usuario completa el pago, MercadoPago envía un webhook al backend. El backend actualiza `User.is_pro` inmediatamente. No se requiere el cron para el flujo normal.

5. **Fallback**: Un cron diario (3:00 AM) ejecuta `SyncMercadoPagoSubscriptionsAction` por si el webhook falla o no llega.

## Solución de Problemas

### Error: "Please install pg package manually"

Si ves este error, asegúrate de haber instalado las dependencias:

```bash
npm install
```

### Error de conexión a la base de datos

1. Verifica que el contenedor de PostgreSQL esté corriendo:
   ```bash
   docker ps
   ```

2. Verifica las variables de entorno en tu archivo `.env`

3. Verifica los logs de Docker:
   ```bash
   npm run docker:logs
   ```

### Limpiar y reiniciar la base de datos

Si necesitas empezar desde cero:

```bash
# Detener y eliminar contenedores y volúmenes
docker-compose down -v

# Levantar nuevamente
npm run docker:up
```

## API admin — miembros internos (app / foro / Mercado Pago)

Rutas bajo el prefijo configurado (p. ej. `/api/v1`). Requieren JWT de **admin** (`requireAdmin`).

| Método | Ruta | Descripción |
|--------|------|-------------|
| POST | `/admin/members/provision` | Crea usuario de app + fila en `InternalMembers`. Si el username o el email ya existen en el foro (o no se pudo consultar), responde 409 `UC-ADM-001` con `result.forumCheck.matches` (id_member, nombre, alta, email enmascarado) y hay que reenviar con `confirmForumDuplicate: true`. Nunca vincula por coincidencia. |
| GET | `/admin/members/by-app-user/:appUserId` | Usuario app + miembro interno (crea miembro si faltaba). |
| PATCH | `/admin/members/by-app-user/:appUserId/forum` | Vincula `forumUserId` / `forumEmail` (manual). |
| PATCH | `/admin/members/by-app-user/:appUserId/mercadopago` | Persiste email MP e IDs; sincroniza `mercadopago_email` en `Users` si hay email. |
| POST | `/admin/members/by-app-user/:appUserId/link-subscription` | Body `{ mpPreapprovalId }`; reutiliza lógica de `link-subscription`. |
| GET | `/admin/members/forum-members/:idMember` | **Rol Admin.** Datos de un miembro del foro para confirmar (email enmascarado) y a qué cuenta está vinculado. |
| GET | `/admin/members/by-app-user/:appUserId/forum-link` | **Rol Admin.** Vínculo de la cuenta en `ForumAccountLinks` (el que usa el login con el foro). |
| POST | `/admin/members/by-app-user/:appUserId/forum-link` | **Rol Admin.** Body `{ forumMemberId }`. Vínculo manual por id_member (misma validación que `forumLinkBackfill --link`): cuenta y miembro existen, miembro activado, ninguno vinculado. `linkedVia = "admin"`, auditado en `AdminMemberAudits` (`forum_account_link`). |
| DELETE | `/admin/members/by-app-user/:appUserId/forum-link` | **Rol Admin.** Body `{ forumMemberId }` (el vínculo que se está viendo; si cambió, 409). Auditado (`forum_account_unlink`). |

Vincular o desvincular olvida al instante el cache del resolver de ese id_member (un solo proceso PM2). Con más procesos, los demás tardarían hasta 60 s (cuenta resuelta) / 5 min (datos del miembro).

Migración: `20260404120000-create-internal-members.cjs`.

## Reto del día (mini-CTF diario)

Un reto por día (hora de Argentina), igual para todos, validado por flag `UC{...}`. Módulo `src/modules/challenges`.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/challenges/today` | **Usuario de la app.** Reto de hoy (enunciado markdown, categoría, dificultad, pista), mi estado (intentos usados/restantes, resuelto), cuántos lo resolvieron hoy y la explicación solo si ya lo resolví. Nunca trae el flag ni su hash. |
| POST | `/challenges/today/attempt` | **Usuario de la app.** Body `{ flag, day? }` (flag ≤ 200). Máx. 10 intentos por usuario por día (en la base, atómico), 5/min por cuenta y 100 cada 10 min por IP. Cualquier incorrecto responde igual. `day` (opcional) evita gastar un intento si el día cambió (`UC-CHL-004`). Intentar cuenta para la racha; resolver suma 15 XP/puntos (uno por reto distinto, igual FREE y PRO). |
| GET | `/challenges/history` | **Usuario de la app.** Mis últimos 7 días; la explicación de días anteriores (o de hoy si ya lo resolví). |
| GET | `/challenges/today/public` | Sin sesión. Solo título, enunciado, categoría y dificultad de hoy (60/min por IP). |

- Flags: solo se guarda `HMAC-SHA256(CHALLENGE_FLAG_SECRET, flagNormalizado)` y se compara en tiempo constante. Normalización: NFC, trim, prefijo `UC{` sin importar mayúsculas, el contenido tal cual (salvo `caseInsensitive`); si se escribe solo el contenido se envuelve en `UC{...}`.
- Programación: el reto de cada día se elige una vez y queda fijo en `ChallengeSchedule` (el usado hace más tiempo primero, sin repetir el de ayer).
- Banco: los flags en texto plano NO van al repo. Se cargan con `node build/jobs/challengesSeed.cli.js --file=/ruta/retos.json` (valida) y `--apply` (crea/actualiza por slug). Ejemplo para desarrollo: `scripts/challenges.example.json`.

## Licencia

ISC

