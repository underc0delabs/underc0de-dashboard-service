# Notificaciones push y bandeja

Módulo: `src/modules/notifications/` (núcleo en `core/`, sin dependencias de Express ni Sequelize).
Envío por FCM: `src/services/pushNotificationService/service/firebasePushMessenger.ts` (firebase-admin).

## Modelo

| Tabla | Para qué |
|---|---|
| `UserNotifications` | Bandeja de cada usuario: `{ id, userId, type, title, body, data (JSONB), readAt, createdAt }`. |
| `UserNotificationPreferences` | Preferencias por categoría. Sin fila = todo activado. |
| `PushNotifications` | Historial de envíos (campañas manuales y automáticas) con contadores y `dedupeKey` única. |

`type`: ver `NOTIFICATION_TYPES` en `core/notificationTypes.ts` (sorteos, `benefit_new`, `event_reminder`,
`forum_reply`, `pro_checkout_reminder`, `private_message`, `friend_birthday`, `feed_*`, `friend_request`,
`friend_accepted`, `generic`). Todo lo que entra a la bandeja pasa por `NotificationDispatcher`, que en el
mismo envío manda la push (respetando preferencias).

Categorías de preferencias: `raffles` (raffle_*), `benefits` (benefit_new, pro_checkout_reminder),
`events` (event_reminder, friend_birthday), `forum` (forum_reply, private_message, feed_*, friend_request,
friend_accepted). `generic` no tiene categoría: siempre se entrega.

Amistades: `friend_request` (al destinatario, `targetId` = id de quien la mandó) y `friend_accepted` (a quien
la mandó, `targetId` = id de quien aceptó); los dos llevan además `data.userId`. Salen de los eventos de
dominio `friend.requested` / `friend.accepted` (módulo connections). Dedupe por par y ventana de 7 días
(mandar, cancelar y volver a mandar no repite el aviso) y tope de 20 avisos de solicitud por remitente y día.

Migraciones:
- `20261208120000-extend-push-notifications-for-campaigns.cjs`
- `20261208120100-create-user-notifications.cjs`
- `20261208120200-create-user-notification-preferences.cjs`

## Payload FCM

```json
{
  "notification": { "title": "…", "body": "…" },
  "data": { "type": "raffle_new", "targetId": "<uuid sorteo>", "notificationId": "123" }
}
```

Todo `data` es string. `targetId` es `""` si no hay destino. `notificationId` es el id del ítem de bandeja
del destinatario (para marcarlo leído). `targetId` según el tipo: sorteo (UUID) para `raffle_*`, comercio
(id) para `benefit_new`, evento (UUID) para `event_reminder`, topic del foro para `forum_reply`.

Se envía con `messaging.sendEach` en lotes de 500 (mismo límite que `sendEachForMulticast`): como cada
destinatario lleva su propio `notificationId`, un multicast (mismo payload para todos) no sirve.
Android sale con prioridad alta (y `FCM_ANDROID_CHANNEL_ID` si está definido); iOS con sonido por defecto.

Dispositivos: desde el 2026-12-15 cada token vive en `UserPushTokens` (uno por dispositivo, hasta 5 por
cuenta; migración `20261215100000-create-user-push-tokens.cjs`). La push sale a **todos** los dispositivos
del usuario; antes solo al último que había abierto la app (`Users.fcmToken`, que se sigue llenando con el
último token por compatibilidad). Un token es de una sola cuenta: si otra cuenta se loguea en el mismo
dispositivo, el token pasa a ella y la anterior deja de recibir push ahí.

- `POST /api/v1/users/fcm-token` `{ token }`: registra el dispositivo. Solo acepta tokens con forma de FCM
  (`[A-Za-z0-9:_-]`, hasta 4096): un JWT responde 400 `UC-FCM-002`.
- `POST /api/v1/users/fcm-token/remove` `{ token }`: lo quita de la cuenta (logout).

Tokens inválidos: si FCM responde `messaging/registration-token-not-registered` o
`messaging/invalid-registration-token`, el token se borra de `UserPushTokens` y de `Users.fcmToken`.
Otros errores (cuota, red, credenciales) no borran el token. **Ojo:** la conexión de Sequelize usa
`omitNull`, así que `Model.update({ campo: null })` no pone NULL; hasta el 2026-12-15 los tokens muertos
nunca se borraban por eso. Los borrados van en SQL directo (`PushTokenRepository`).

Si Firebase no está inicializado (sin credenciales o `FIREBASE_DISABLED=true`), la bandeja se guarda
igual y el envío queda en estado `inbox_only`.

## Endpoints de la app

Todas con `Authorization: Bearer <token de la app>`. Un token del panel recibe 403 (salvo
`GET /notifications`, ver abajo). Respuesta con el formato habitual (`SuccessResponse`):
`{ status, success, msg, result }`.

### `GET /api/v1/notifications?page=0&page_count=20`

`page` desde 0; `page_count` entre 1 y 100 (default 20). Orden: más nuevas primero.

```json
{
  "result": {
    "items": [
      {
        "id": 123, "userId": 45, "type": "raffle_new",
        "title": "Nuevo sorteo: Teclado", "body": "Participá desde la app antes del 10/12 20:00.",
        "data": { "targetId": "0b6…" }, "readAt": null, "createdAt": "2026-12-08T15:00:00.000Z"
      }
    ],
    "total": 1,
    "unread": 1
  }
}
```

Compatibilidad: con un token del **panel**, `GET /notifications` sigue devolviendo el listado viejo de
envíos (para el admin ya desplegado). El admin nuevo usa `GET /admin/notifications`.

### `POST /api/v1/notifications/:id/read`

Marca una notificación propia como leída (si ya lo estaba, conserva `readAt`).
Respuesta: `{ result: { item, unread } }`. 404 `UC-NTF-001` si no existe o es de otro usuario.

### `POST /api/v1/notifications/read-all`

Respuesta: `{ result: { updated, unread: 0 } }`.

### `GET /api/v1/users/me/notification-preferences`

Respuesta: `{ result: { raffles: true, benefits: true, events: true, forum: true } }`.

### `PUT /api/v1/users/me/notification-preferences`

Body: `{ raffles?, benefits?, events?, forum? }` (booleanos; las claves que faltan conservan su valor).
Respuesta: las cuatro preferencias completas. 400 `UC-NTF-004` con claves desconocidas o valores no booleanos.

## Endpoints del panel

### `POST /api/v1/admin/notifications/send` (rol Admin)

```json
{
  "title": "Mantenimiento",
  "body": "El sábado a las 10 la app puede no estar disponible.",
  "type": "generic",
  "targetId": null,
  "audience": "all"
}
```

- `audience`: `"all" | "pro" | "free" | { "userIds": [1, 2] }` (hasta 5000 ids). PRO = misma regla que el
  panel (`resolveUserVip`). Solo usuarios activos (`status = true`).
- `type` opcional (default `generic`); si no es `generic`, `targetId` es obligatorio.
- Título hasta 120 caracteres, cuerpo hasta 500.
- Crea la bandeja de cada destinatario (aunque no tenga token) y manda push respetando preferencias.

Respuesta 201:

```json
{
  "result": {
    "campaignId": 10, "status": "sent", "audience": "all",
    "recipientCount": 830, "pushSentCount": 790, "pushFailedCount": 12, "invalidTokensRemoved": 9
  }
}
```

`status`: `sent` (todo OK), `partial`, `failed`, `inbox_only` (nadie con token o Firebase apagado),
`no_recipients`. Errores: `UC-NTF-002` (payload), `UC-NTF-003` (audiencia).

### `GET /api/v1/admin/notifications?page=0&page_count=20` (usuarios del panel)

Historial (manuales y automáticos): `{ result: { items: [...], total } }`, cada ítem con
`id, title, body, type, targetId, audience, audienceUserIds, source (manual|auto), status,
recipientCount, pushSentCount, pushFailedCount, invalidTokensRemoved, createdAt, createdBy { id, name }`.

`POST /api/v1/notifications` (panel viejo) sigue funcionando y pasa por el mismo envío.

## Disparadores automáticos

Cada envío automático guarda una `dedupeKey` única en `PushNotifications`; si ya existe, no se envía de
nuevo (reintentos, job repetido o dos instancias en paralelo).

| Tipo | Cuándo | Audiencia | dedupeKey |
|---|---|---|---|
| `raffle_new` | El admin publica un sorteo (o hace visible uno publicado). Solo si está visible y no venció. | Todos, o PRO si es `proOnly`; filtra país/provincia del sorteo. | `raffle_new:<id>` |
| `raffle_closing` | Job cada 10 min: sorteos publicados que cierran en ≤ 24 h. Se omite si se publicó hace < 12 h (ya recibieron raffle_new). | Igual que raffle_new, sin los que ya participan. | `raffle_closing:<id>` |
| `raffle_result` | Sorteo (manual o automático al cierre). | Ganador: "¡Ganaste!"; resto de participantes: "Ya hay ganador". En un re-sorteo, solo el nuevo ganador. | `raffle_result:<id>:<drawNumber>:winner/participants` |
| `benefit_new` | Alta de comercio activo, o comercio que se activa por primera vez. | Todos. | `benefit_new:<id>` |
| `event_reminder` | Job: eventos visibles que empiezan mañana (fecha de Argentina), desde la hora `NOTIFICATIONS_EVENT_REMINDER_HOUR` (default 10). | Todos. | `event_reminder:<id>:<fecha>` |
| `forum_reply` | Webhook desde api-foro (ver abajo). | El autor del topic. | `forum_reply:<messageId>` |

Los módulos de sorteos y comercios emiten eventos de dominio (`src/helpers/domainEvents.ts`); el módulo
de notificaciones los escucha y los procesa después de responder, así un error de envío nunca rompe la
acción del admin.

Job manual: `POST /api/v1/cron/notifications-scan` (header `X-Cron-Secret` o JWT del panel).

Variables: `NOTIFICATIONS_AUTO_DISABLED=true` (apaga disparadores y job),
`NOTIFICATIONS_CRON_DISABLED=true` (solo el job), `NOTIFICATIONS_EVENT_REMINDER_HOUR`,
`FCM_ANDROID_CHANNEL_ID`.

## forum_reply

El foro es SMF externo y las respuestas se publican directo contra `api-foro` (PHP): este backend solo
lee (`/forum/list`, `/forum/replies` vía `forumApiProxy.ts`), así que no se entera cuando alguien
responde. Opciones evaluadas:

1. **Webhook desde api-foro (implementado del lado backend).** Después de guardar una respuesta,
   api-foro llama a:

   `POST /api/v1/integrations/forum/reply-notification` con header `X-Cron-Secret: <CRON_SECRET>`

   ```json
   {
     "messageId": "98765", "topicId": "12345", "topicTitle": "Duda con Burp",
     "recipientEmail": "autor-del-topic@…", "recipientUsername": "autor",
     "authorName": "quien respondió", "authorEmail": "…"
   }
   ```

   El backend busca al usuario de la app por email (o nombre de usuario), no notifica al propio autor y
   deduplica por `messageId`. Respuesta `{ result: { sent: 0 | 1 } }`.
   **Falta:** el cambio en api-foro (PHP), que no está en estos repos.
2. Polling de `smf_messages` vía `FORUM_DB_*` (`forumSmfDb.ts`): posible, pero exige acceso de lectura
   a la base del foro desde el VPS, un cursor persistente y mapear miembros SMF ↔ usuarios de la app.
   Descartado por ahora.

Hasta que api-foro llame al webhook, `forum_reply` está soportado (tipo, preferencia `forum`, payload)
pero no se dispara.
