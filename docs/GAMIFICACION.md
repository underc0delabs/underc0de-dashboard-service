# Gamificación: insignias, rachas y ranking del mes

Código: `src/modules/gamification/`. Migración: `migrations/20261208120000-create-gamification.cjs`.

## Tablas

| Tabla | Para qué |
|---|---|
| `UserBadges` (`userId`, `badgeId`, `awardedAt`) | Insignias otorgadas. Índice único `(userId, badgeId)`: nunca se duplican. |
| `UserDailyActivity` (`userId`, `date`, + `forumLevel`) | Tabla del módulo `userActivity` (la llena el jwtValidator en cada request autenticado de la app). Gamificación la reutiliza para rachas y ranking y le agrega `forumLevel` = nivel 1–4 del foro ese día (si la app mandó el token del foro). |

Las consultas son compatibles con Postgres 9.2 (sin `ON CONFLICT`): la idempotencia se hace con `INSERT ... WHERE NOT EXISTS` + el índice único.

## Catálogo de insignias

Definido en código: `core/domain/badgeCatalog.ts` (id, nombre, descripción, ícono emoji, categoría, criterio). Los `id` se guardan en la base: **no renombrarlos**. Las insignias otorgadas no se revocan (por ejemplo, si alguien deja de ser PRO).

| id | Criterio |
|---|---|
| `profile_complete` | Nombre, apellido, teléfono, nacimiento, país y provincia cargados (mismo criterio que la app) |
| `first_raffle` / `ten_raffles` | 1 / 10 filas en `RaffleParticipants` |
| `raffle_winner` | Ganador en `RaffleDraws` (no `superseded`) |
| `event_attendee` | Al menos un check-in en `BingoCheckins` (se cruza `BingoParticipants.email` con `Users.email`, sin distinguir mayúsculas) |
| `first_connection` | Una amistad aceptada en `UserConnections` |
| `pro_member` | `Users.is_pro` o un `SubscriptionPlans` `ACTIVE` |
| `anniversary_1y` | 365 días desde `Users.createdAt` |
| `forum_first_post` / `forum_10_replies` | 1 / 10 mensajes en el foro (ver limitación) |

### Insignias del foro: de dónde sale el dato

No se usa la DB del foro (no está configurada en prod). La app manda el JWT del foro del usuario en el header **`X-Forum-Token`** y el backend llama a `api.php?action=activity&days=10000&maxPost=1` con ese token: la API cuenta los mensajes del dueño del token. Antes de llamar se comprueba que el token sea del mismo usuario (member_name = `username` o email = `email`); si `FORUM_JWT_SECRET` está configurado, además se verifica la firma localmente.

Limitaciones:
- La API del foro no distingue temas de respuestas: "10 respuestas" = 10 mensajes en total.
- Sin `X-Forum-Token` (o si el foro no responde) esas dos insignias quedan "sin datos": no se otorgan ni se dan por perdidas, y el job periódico no las puede evaluar.

## Evaluación (idempotente)

- `GET /api/v1/users/me/badges`: evalúa, inserta lo que falte y devuelve `newlyAwarded` con lo otorgado **en ese pedido** (la app lo usa para la celebración).
- Job opcional: `GAMIFICATION_BADGES_CRON_ENABLED=true` recorre todos los usuarios activos (sin foro). Horario: `GAMIFICATION_BADGES_CRON` (cron en hora de Argentina, default `15 4 * * *`). También a mano: `POST /api/v1/cron/gamification-badges` (mismo auth que los demás crons).

## Rachas

Un día cuenta como activo si hay fila en `UserDailyActivity` (hora de Argentina): la crea cualquier request autenticado de la app, y la app además llama a `POST /api/v1/users/me/activity` al abrirse con sesión (que también guarda el nivel del foro). Llamarlo varias veces el mismo día no suma. La racha actual sigue viva si el último día activo es hoy o ayer; la máxima es el tramo más largo histórico.

## Ranking del mes

`GET /api/v1/leaderboard?month=YYYY-MM` (sin `month` = mes actual; meses futuros → `UC-GAM-001`). Auth opcional: con sesión devuelve `me` (posición, puntos y desglose propio).

| Acción en el mes (hora de Argentina) | Puntos |
|---|---|
| Participar en un sorteo | 10 c/u |
| Amistad aceptada (suman los dos) | 15 c/u |
| Evento presencial con check-in (eventos distintos) | 20 c/u |
| Insignia nueva | 25 c/u |
| Día activo en la app | 2 c/u |
| Bono de racha: cada 7 días seguidos dentro del mes | 10 |

Pesos en `core/domain/leaderboardPoints.ts`. Desempate: username. Empates comparten puesto. Solo se exponen `position`, `username`, `avatarUrl`, `level` (nivel 1–4 del foro del último día registrado), `points` e `isSelf`. Se cachea 60 s en memoria por mes.

Nota: el primer mes, quien ya cumplía criterios recibe varias insignias de golpe (25 pts c/u).

## Endpoints

| Método y ruta | Auth | Respuesta (`result`) |
|---|---|---|
| `GET /users/me/badges` | JWT app (+ `X-Forum-Token` opcional) | `{ badges[], newlyAwarded[], streak, forumDataAvailable }` |
| `GET /users/:id/badges` | Pública | Solo insignias otorgadas: `[{ id, name, description, icon, awardedAt }]` |
| `POST /users/me/activity` | JWT app (+ `X-Forum-Token` opcional) | `{ day, streak, forumLevel }` |
| `GET /leaderboard?month=YYYY-MM` | Opcional | `{ month, entries[≤50], me, pointsTable, totalParticipants }` |

## Despliegue

1. `npm run migrate:up` (crea `UserBadges` y agrega `forumLevel` a `UserDailyActivity`; requiere la migración de `UserDailyActivity`, que corre antes por fecha).
2. Opcional: `GAMIFICATION_BADGES_CRON_ENABLED=true` en el entorno del API.
