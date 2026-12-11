# Sorteos (chances extra, compartir) y programa de referidos

## Qué hace

### Chances ("entradas") por participante
Cada participante de un sorteo tiene **1 entrada base** y suma entradas extra por:

| Motivo | Cómo se calcula | Variable | Default |
|---|---|---|---|
| Perfil completo | `isProfileComplete(user)`: nombre, apellido, teléfono, nacimiento, país y provincia con texto. Se evalúa **al sortear**. | `RAFFLE_BONUS_PROFILE_COMPLETE` | 1 |
| PRO | mismo criterio que los sorteos solo PRO (`vip` o `is_pro`). Se evalúa **al sortear**. | `RAFFLE_BONUS_PRO` | 1 |
| Referidos | filas en `RaffleBonusEntries` (motivo `referral_inviter` / `referral_invitee`), con tope por sorteo. | `REFERRAL_BONUS_MAX_PER_RAFFLE` | 5 |

El sorteo (automático al vencer la participación, `POST /admin/raffles/:id/draw` y `/redraw`) elige al ganador
con probabilidad proporcional a sus entradas (`crypto.randomInt` sobre el total de entradas). El evento
`drawn`/`redrawn` guarda `totalEntries` además de `participantCount`. La elegibilidad por ubicación y PRO
sigue validándose al inscribirse (`POST /raffles/:id/enter`), sin cambios.

El paso `closed → drawn` ahora es un UPDATE condicional (`markDrawnIfClosed`): si dos pedidos sortean a la
vez (cron + app), gana el primero y no se duplica el sorteo.

`GET /raffles/:id` y `POST /raffles/:id/enter` devuelven `myEntries`:
```json
{ "total": 3, "breakdown": [{"reason":"base","entries":1},{"reason":"profile_complete","entries":1},{"reason":"referral","entries":1}],
  "bonuses": [{"reason":"profile_complete","entries":1,"achieved":true},{"reason":"pro","entries":1,"achieved":false},
              {"reason":"referral","entries":1,"achieved":false,"current":1,"max":5}] }
```

### Referidos
- Cada usuario tiene un `Users.referralCode` (8 caracteres, sin 0/O/1/I/L), creado la primera vez que pide
  `GET /api/v1/referrals/me`. **No se reutiliza `shareCode`**: es de Conexiones y se puede rotar (revocar),
  y un código de referidos tiene que ser estable.
- El alta `POST /api/v1/users` (cuenta nueva desde la app) acepta `referralCode` opcional. Si es válido se
  crea la fila en `UserReferrals` y se acreditan entradas al invitador (`REFERRAL_BONUS_INVITER`) y al
  invitado (`REFERRAL_BONUS_INVITEE`) en todos los sorteos con estado en `REFERRAL_BONUS_RAFFLE_STATUSES`
  (default `published,draft` = activos y próximos). Un código inválido no frena el alta (queda en el log
  `[referrals] alta <id> sin referido: <motivo>`).
- Anti-abuso: no auto-referirse, un invitador por cuenta (índice único en `UserReferrals.inviteeId`), solo
  cuentas nuevas (el referido solo se registra en el alta y la cuenta debe tener < 24 h), invitador activo,
  tope de entradas por referidos por sorteo.
- `GET /api/v1/referrals/me` → `{ code, inviteCount, canClaim, invitees: [{id, userId, displayName, username, avatar, joinedAt}], rewards }`.
  `canClaim` = la cuenta tiene menos de 24 h y todavía no tiene invitador.
- `POST /api/v1/referrals/claim` `{ code, channel? }` → `{ ok: true, rafflesRewarded }` o `{ ok: false, reason }`.
  Carga el código después del alta (instaló desde la tienda y el link no llegó a la app, o se olvidó de
  cargarlo). Mismas reglas que el alta. Límite: 10 por cuenta y 30 por IP por hora.
- **Canal** (`UserReferrals.channel`): qué tarjeta o link se compartió (`credential`, `badge`, `level`,
  `profile`, `invite`, `raffle`). Viaja como `?c=` en el link, `referralChannel` en el alta y `channel` en el
  claim; fuera de esa lista se guarda null. Referidos por canal:
  `SELECT COALESCE(channel,'(sin dato)') canal, COUNT(*) FROM "UserReferrals" GROUP BY 1 ORDER BY 2 DESC;`
- **Tope diario**: un invitador suma como mucho `REFERRAL_MAX_PER_INVITER_PER_DAY` (10) invitados en 24 h
  (motivo `inviter_daily_limit`). El foro no verifica el email: crear cuentas falsas es barato.

### Links públicos (no hay universal links / app links)
| URL | Deep link que abre | Contenido |
|---|---|---|
| `GET /raffle/:id` | `underc0de://raffle/<id>` | metas OG (título, descripción, imagen) + botones de tiendas |
| `GET /invite/:code?c=<canal>` | `underc0de://invite/<code>?c=<canal>` | "@usuario te invita", código + botón copiar, OG por canal (`public/og/invite-<canal>.png`, 1200×630), Play Store con install referrer `ref=<code>&c=<canal>` |

`/invite/:code` solo muestra el usuario del foro del dueño del código (dato público); si el código no existe
o la cuenta está inactiva muestra la invitación genérica sin código. En iOS no abre el esquema solo (Safari
muestra un error si la app no está): el botón «Abrir en la app» sí. Limitada a 60 pedidos/min por IP.

En Android se usa `intent://...;package=org.underc0de;S.browser_fallback_url=<Play Store>` (si la app no
está instalada va directo a la tienda). Los sorteos en borrador u ocultos devuelven una página genérica 404.

## Configuración pendiente (externa)
1. **Migración**: `npm run migrate:up` (`20261208120400-create-referrals-and-raffle-bonus-entries.cjs`).
2. **nginx**: `/raffle/` y `/invite/` tienen que llegar al Node igual que `/connect/` (hoy el server los
   atiende en la raíz, fuera de `/api/v1`).
3. **Variables** (todas opcionales, ver `.env.example`): `RAFFLE_BONUS_*`, `REFERRAL_BONUS_*`,
   `PUBLIC_WEB_BASE_URL` (si no está se usa `x-forwarded-proto` + host), `PLAY_STORE_URL` (default
   `org.underc0de`), `APP_STORE_URL` (sin default: si falta no se muestra el botón de App Store).
4. **App**: Android necesita una build nueva con los intent-filters `underc0de://raffle` y `underc0de://invite`
   (iOS ya acepta cualquier host del esquema `underc0de`).
5. Si más adelante se configuran universal links / app links, `/raffle/:id` y `/invite/:code` ya son las URLs
   https a declarar en `apple-app-site-association` / `assetlinks.json`.
