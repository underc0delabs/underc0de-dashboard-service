# Foro: guardados, seguidos y "Para vos"

Tablas (migraciones `20261208120100-create-saved-posts.cjs`, `20261208120200-create-followed-topics.cjs`):

- `SavedPosts` y `FollowedTopics`: `userId` (FK Users, cascade), `topicId` (id del tema en el foro SMF), `title`, `authorName`, `snapshot` (jsonb: `replyCount`, `viewCount`, `postedAt`). Único `(userId, topicId)`. Máx. 200 por usuario y tipo (`UC-FRM-002`).
- `FollowedTopics` además: `lastKnownReplyCount` (respuestas ya avisadas; al seguir se toma `snapshot.replyCount`) y `lastNotifiedAt`.

## Endpoints (JWT de la app)

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/api/v1/forum/saved` | Mis guardados (más nuevos primero) |
| POST | `/api/v1/forum/saved` | Guardar `{topicId, title, authorName?, snapshot?}` (idempotente) |
| DELETE | `/api/v1/forum/saved/:topicId` | Quitar |
| GET/POST/DELETE | `/api/v1/forum/following[/:topicId]` | Igual, para temas seguidos |
| GET | `/api/v1/forum/topics/:topicId/status` | `{saved, following}` (botones de PostDetail) |
| GET | `/api/v1/forum/for-you?limit=50` | Feed "Para vos" (máx. 100) |

## Feed "Para vos"

La API del foro (`api.php?action=list`) **no permite filtrar** por categoría, board ni tags: el board está fijo en 121 ("Dudas y pedidos generales") y cada tema trae solo `id_topic`, `subject` (base64), `poster_name`, `last_poster_name`, `num_replies`, `num_views`, fechas, `locked`, `is_sticky`. No hay acceso a la DB del foro para leer tags.

Por eso `/forum/for-you` trae el listado (vía `forumApiProxy`) y lo ordena en el backend (`src/modules/forumLibrary/core/domain/forYouFeed.ts`):

- Intereses: skills del perfil profesional (peso 3), palabras de títulos seguidos (1,5) y guardados (1), sin stopwords (máx. 30 por fuente). Si un término sale de varias fuentes, suma 0,5.
- Match por palabra/frase completa sobre el asunto normalizado (sin acentos/mayúsculas), con plural y versión (`python3`); `java` no matchea `javascript`.
- Temas seguidos: +2.
- Orden: con coincidencias primero (puntaje, después actividad); luego el resto por actividad. Sin intereses → `personalized: false` y orden por actividad.
- Respuesta con el mismo formato que `/forum/list` (`{error:false, emsg:[...]}`) + `personalized`, `interests`, y en cada item `for_you_score` y `for_you_matches`.

Si a futuro el foro expone boards o tags, se suman como términos en `buildInterestTerms`.

## Hook para push: "te respondieron en un tema que seguís"

Servicio registrado en el DependencyManager como `forumLibraryService` (`src/modules/forumLibrary/core/forumLibraryService.ts`):

```ts
const forumLibrary = dependencyManager.resolve("forumLibraryService") as IForumLibraryService;

// 1) Qué avisar (no modifica nada):
const events = await forumLibrary.collectFollowedTopicReplyEvents();
// events: [{ topicId, title, replyCount, lastPosterName, recipients: [{ userId, newReplies }] }]

// 2) Mandar los push a recipients[].userId (deep link sugerido: postDetail con id=topicId, title)

// 3) Marcar como avisado (por tema), para no repetir:
await forumLibrary.acknowledgeFollowedTopicReplies(event.topicId, event.replyCount);
// (o collectFollowedTopicReplyEvents({ acknowledge: true }) para detectar y marcar en un paso)
```

- Quien escribió la última respuesta (`last_poster_name` = username de la app) no se avisa a sí mismo.
- Solo mira los temas del listado actual del foro (los últimos 100 con actividad), que es donde aparecen las respuestas nuevas.
- También por HTTP, para un cron o para revisar: `GET /api/v1/cron/forum/followed-topic-replies[?acknowledge=1]` con `X-Cron-Secret` o JWT de admin.
- Para un tema puntual: `forumLibrary.getTopicFollowerUserIds(topicId)`.
