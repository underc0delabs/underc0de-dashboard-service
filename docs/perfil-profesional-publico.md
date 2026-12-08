# Perfil profesional público

## Datos

Columnas nuevas en `Users` (migración `20261208120000-add-professional-profile-to-users.cjs`):

| Campo | Tipo | Validación |
|---|---|---|
| `headline` | varchar(120) | una línea, máx. 120 |
| `bio` | varchar(300) | máx. 300, admite saltos de línea |
| `skills` | jsonb (lista de textos) | máx. 20, cada una máx. 40, sin duplicados (ignora mayúsculas). También acepta `"a, b, c"` |
| `githubUrl` | varchar(255) | http/https, host `github.com` o subdominio |
| `linkedinUrl` | varchar(255) | http/https, host `linkedin.com` o subdominio |
| `websiteUrl` | varchar(255) | http/https, sin usuario/contraseña |
| `certifications` | jsonb (lista de `{name, issuer, year, url}`) | máx. 15; `name` obligatorio (máx. 120), `issuer` máx. 120, `year` 1970..año+1, `url` http/https. Filas totalmente vacías se ignoran |

Lógica: `src/modules/users/core/domain/professionalProfile.ts`. Si algo falla → 400 `UC-PRO-001` con el campo en el mensaje, y no se guarda nada.

## Edición

Mismo flujo de edición propia: `PATCH /api/v1/users/:id` (dueño o admin). Las claves profesionales **no** están en `PRIVILEGED_EDIT_KEYS`: las puede cambiar el propio usuario. Se pueden mandar sueltas (`headline`, `skills`, …) o dentro de `professionalProfile: {...}`. Solo se tocan las claves que vienen; para borrar se manda `""`, `[]` o `null` (se guarda `""`/`[]`).

## Visibilidad

- `GET /users/get-by-username/:u` y `GET /users/me` devuelven `professionalProfile` (objeto normalizado: `null` en vez de `""`).
- A terceros, `toPublicUserProfile` (`src/modules/users/core/domain/publicUserProfile.ts`, lista blanca) agrega solo `professionalProfile`; email, teléfono, DNI, pagos, token push, etc. siguen siendo privados.
- `connections` (preview / amigos / solicitudes) suma `headline`.

## Página compartible `GET /u/<username>`

HTML liviano sin JS (`src/helpers/publicProfilePage.ts`, ruta `src/routes/PublicProfilePageRoute.ts`), con meta Open Graph / Twitter, botón "Ver en la app" (`underc0de://u/<username>`) y botones de descarga. 404 amable si el usuario no existe o está inactivo. Rate limit 60/min por IP y `Cache-Control: public, max-age=300`.

Configuración (opcional, `.env`):

- `PUBLIC_WEB_BASE_URL`: origen para `og:url` (por defecto el host del pedido; detrás de nginx conviene definirlo).
- `PUBLIC_APP_STORE_URL`, `PUBLIC_PLAY_STORE_URL`: links de descarga. Sin ellos no se muestran los botones.

**Infra:** igual que `/connect/<code>`, `/u/` tiene que llegar al Node (fuera de `/api/v1`). Si nginx solo proxea `/api/` y `/connect/`, agregar `location /u/ { proxy_pass ...; }`.
