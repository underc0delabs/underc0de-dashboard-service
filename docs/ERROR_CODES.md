# Códigos de error

Cada error que ve un usuario termina en `[CÓDIGO · ref XXXXXX]`, por ejemplo:

> Mercado Pago no pudo crear la suscripción: … [UC-MP-003 · ref 32ec76]

- **Código:** indica qué pasó (tabla de abajo).
- **ref:** identifica esa ocurrencia puntual. En el servidor:
  `pm2 logs underc0de-dashboard-service --nostream --lines 5000 | grep "ERR 32ec76"`.
  Si es un 500, también queda el stack con la misma ref.

Los errores sin código específico usan `UC-<ÁREA>-<STATUS>`. El área son las tres primeras letras de la ruta, por ejemplo `UC-RAF-404` para `/raffles`.

## Backend (`src/helpers/errorCodes.ts`)

| Código | Significado |
|---|---|
| UC-AUTH-001 | La petición no trae token |
| UC-AUTH-002 | Falta el prefijo `Bearer` |
| UC-AUTH-003 | Token inválido (firma o formato, o el foro lo rechazó) |
| UC-AUTH-004 | Token vencido |
| UC-AUTH-005 | `X-User-Id` no corresponde al dueño del token |
| UC-AUTH-006 | Usuario o contraseña incorrectos |
| UC-AUTH-007 | Tu rol del panel no tiene acceso a esa sección (p. ej. Gestion fuera de la gestión interna) |
| UC-AUTH-500 | El servidor no tiene configurados los secretos de JWT |
| UC-REQ-001 | Id inválido |
| UC-USR-001 | El usuario no existe |
| UC-USR-002 | El usuario no está activo |
| UC-USR-003 | Se intentó crear un miembro desde el panel con `POST /users` (hay que usar Alta miembro) |
| UC-USR-004 | Alta sin nombre o apellido |
| UC-USR-005 | Fecha de nacimiento inválida o fuera de rango (la app acepta de 10 a 100 años) |
| UC-FCM-001 | Token de notificaciones enviado antes de que exista el usuario |
| UC-FCM-002 | Lo enviado como token de notificaciones no tiene forma de token FCM (p. ej. un JWT) |
| UC-NTF-001 | La notificación no existe o no es del usuario |
| UC-NTF-002 | Envío de notificación inválido (título, cuerpo, tipo o `targetId`) |
| UC-NTF-003 | Audiencia de notificación inválida |
| UC-NTF-004 | Preferencias de notificación con claves o valores inválidos |
| UC-SUB-001 | La suscripción no existe |
| UC-MP-001 | El email de Mercado Pago tiene un formato inválido |
| UC-MP-002 | El email de Mercado Pago es el de la cuenta que cobra |
| UC-MP-003 | Mercado Pago rechazó o falló al crear la suscripción (el mensaje trae el detalle de MP) |
| UC-MP-004 | Falta configurar `MERCADO_PAGO_PRICE` |
| UC-MP-005 | El usuario no tiene ningún email para pagar |
| UC-PRO-001 | Algún campo del perfil profesional es inválido (largo, URL no http/https, demasiadas skills o certificaciones); el mensaje dice cuál |
| UC-FRM-001 | `topicId` inválido o datos del tema del foro mal formados (guardados / seguidos) |
| UC-FRM-002 | Se llegó al máximo de temas guardados o seguidos |
| UC-GAM-001 | `?month=` del ranking no es `YYYY-MM` válido o es un mes futuro |
| UC-GAM-002 | El id de `/users/:id/badges` no es numérico |
| UC-WAL-001 | Apple Wallet no está configurado: faltan variables `APPLE_WALLET_*` o `PUBLIC_BASE_URL` (el log del servidor lista cuáles faltan) |
| UC-WAL-002 | Google Wallet no está configurado: faltan `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_PATH` o `PUBLIC_BASE_URL` |
| UC-WAL-003 | No se pudo firmar el pase: el certificado, la clave o la service account no se pueden leer o no corresponden |
| UC-WAL-004 | El link de descarga del pase de Apple venció o ya se usó (pedir uno nuevo desde la app) |
| UC-WAL-005 | El web service de actualizaciones de PassKit está apagado (`APPLE_WALLET_UPDATES_ENABLED`) |
| UC-SRV-500 | Error interno: buscar la ref en el log para ver el stack |
| UC-VER-400 | `GET /app/latest-version`: `platform` falta o no es `ios`/`android` |
| UC-VER-429 | `GET /app/latest-version`: demasiados pedidos desde la misma IP |
| UC-VER-503 | `GET /app/latest-version`: no se pudo armar la respuesta |
| UC-ADM-002 | Usuario del panel: nombre, email, usuario, contraseña o rol inválidos |
| UC-ADM-003 | Tu rol no puede administrar esa cuenta o asignar ese rol |
| UC-ADM-004 | No podés borrarte, desactivarte ni quitarte el rol de administrador |
| UC-ADM-005 | Es el último Admin activo: no se puede borrar, desactivar ni bajar de rol |
| UC-ADM-006 | El email o el usuario ya los usa otra cuenta del panel |
| UC-ADM-007 | Para cambiar tu contraseña hace falta la actual (y no coincide) |
| UC-ADM-404 | La cuenta del panel no existe |
| UC-ADM-409 | La cuenta del panel tiene registros asociados (p. ej. notificaciones que creó): desactivala en vez de borrarla |
| UC-GES-001 | Gestión: faltan datos obligatorios o tienen formato inválido |
| UC-GES-002 | Gestión: un área o encargado elegido no existe |
| UC-GES-003 | Gestión: esa cuenta de la app ya está vinculada a otro integrante del staff |
| UC-GES-404 | Gestión: el registro no existe |
| UC-GES-409 | Gestión: no se puede borrar porque tiene registros asociados |
| UC-GCA-001 | Gestión (institutos, tipos de donación, proveedores, speakers, merchandising): faltan datos obligatorios o tienen formato inválido |
| UC-GCA-002 | Gestión: el responsable elegido no existe en el staff |
| UC-GCA-404 | Gestión (catálogos): el registro no existe |
| UC-GCA-409 | Gestión (catálogos): no se puede borrar porque tiene registros asociados |
| UC-GEM-001 | Empresas: nombre, encargado, teléfono, web, Instagram o tipo de donación inválidos |
| UC-GEM-002 | Empresas: el tipo de donación elegido no existe |
| UC-GEM-404 | Empresas: la empresa no existe |
| UC-GEM-409 | Empresas: no se puede borrar porque tiene pasantías asociadas |
| UC-GPS-001 | Pasantes: nombre, teléfono, email o tipo de práctica inválidos |
| UC-GPS-002 | Pasantes: la institución elegida no existe |
| UC-GPS-404 | Pasantes: el pasante no existe |
| UC-GPS-409 | Pasantes: no se puede borrar porque tiene pasantías asociadas |
| UC-GPN-001 | Pasantías: pasante, empresa, fechas o modalidad inválidos |
| UC-GPN-002 | Pasantías: el pasante o la empresa elegidos no existen |
| UC-GPN-404 | Pasantías: la pasantía no existe |
| UC-GPB-001 | Publicaciones: título, medios, estado o fecha inválidos |
| UC-GPB-404 | Publicaciones: la publicación no existe |
| UC-GEV-001 | Eventos (gestión): título, tipo, fechas, horas o modalidad inválidos |
| UC-GEV-002 | Eventos (gestión): el staff, merchandising o speaker elegido no existe |
| UC-GEV-403 | Eventos: el evento está publicado en la app (o es de la gestión interna); solo un Admin cambia sus datos públicos o lo borra |
| UC-GEV-404 | Eventos (gestión): el evento no existe |
| UC-GAR-001 | Archivo adjunto: llegó vacío o cortado |
| UC-GAR-002 | Archivo adjunto: supera el tamaño máximo (logo 2 MB; contrato, CV y flyer 5 MB) |
| UC-GAR-003 | Archivo adjunto: extensión no permitida |
| UC-GAR-004 | Archivo adjunto: el contenido no coincide con la extensión |
| UC-GAR-005 | Archivo adjunto: campo desconocido o más de un archivo por campo |
| UC-GAR-403 | Archivo adjunto: el enlace de descarga venció o la firma no es válida (pedir uno nuevo) |
| UC-GAR-404 | Archivo adjunto: el registro no tiene ese archivo o no está en el servidor |
| UC-GAR-500 | Archivo adjunto: no se pudo guardar en el servidor |
| UC-UDY-101 | Underc0de Day (tareas): título, columna, fecha o comentario faltantes o inválidos |
| UC-UDY-102 | Underc0de Day (tareas): la columna o el responsable elegido no es de la edición |
| UC-UDY-103 | Underc0de Day (tareas): no se puede borrar la columna (tiene tarjetas o es la última) |
| UC-UDY-104 | Underc0de Day (tareas): la tarea, columna, comentario o imagen no existe en la edición |
| UC-UDY-201 | Underc0de Day (imágenes de tareas): no llegó la imagen |
| UC-UDY-202 | Underc0de Day (imágenes de tareas): supera los 3 MB |
| UC-UDY-203 | Underc0de Day (imágenes de tareas): no es JPG, PNG, GIF ni WEBP |
| UC-UDY-204 | Underc0de Day (imágenes de tareas): el enlace venció o la firma no es válida |
| UC-UDY-301 | Underc0de Day (conocimiento): archivo no soportado, vacío o que no es de texto |
| UC-UDY-302 | Underc0de Day (conocimiento): supera los 12 MB o el máximo de texto |
| UC-UDY-303 | Underc0de Day (conocimiento): no se pudo extraer texto (PDF escaneado, docx roto) |
| UC-UDY-501 | Underc0de Day (asistente IA): pregunta vacía o demasiado larga |
| UC-UDY-502 | Underc0de Day (asistente IA): falta la API key de Claude en el servidor |
| UC-UDY-503 | Underc0de Day (asistente IA): se alcanzó el tope de gasto mensual o de consultas por hora |
| UC-UDY-504 | Underc0de Day (asistente IA): la API de Claude falló o no respondió |
| UC-INT-001 | Intelligence: el módulo está desactivado (INTEL_HABILITADO=false) |
| UC-INT-002 | Intelligence: la acción no se puede hacer en el estado actual (ciclo de vida, topes de gasto, validación) |
| UC-INT-003 | Intelligence: sección o acción desconocida |
| UC-INT-404 | Intelligence: recomendación, borrador, cambio, informe o token inexistente |
| UC-INT-409 | Intelligence: el registro cambió mientras tanto (otro admin o un agente) |
| UC-INT-502 | Intelligence: falló el puente del foro, Google, el MCP del foro o la API de Claude |
| UC-UDY-001 | Underc0de Day: faltan datos obligatorios o tienen formato inválido |
| UC-UDY-002 | Underc0de Day: la empresa, nivel, área o persona elegida no existe en esa edición |
| UC-UDY-003 | Underc0de Day: logo con formato no permitido, de más de 3 MB o que no es una imagen |
| UC-UDY-004 | Underc0de Day: importación sin filas, sin columnas reconocidas o demasiado grande |
| UC-UDY-005 | Underc0de Day: cotización del dólar en modo manual, o DolarApi / Bluelytics no respondieron |
| UC-UDY-403 | Underc0de Day: el enlace del logo venció o la firma no es válida (pedir uno nuevo) |
| UC-UDY-404 | Underc0de Day: la edición, el módulo o el registro no existe |
| UC-UDY-409 | Underc0de Day: no se puede borrar la edición porque tiene datos cargados |
| UC-UDY-500 | Underc0de Day: no se pudo guardar el archivo en el servidor |

## App (`underc0demobileapp/src/Utils/errorCode.ts`)

| Código | Significado |
|---|---|
| UC-APP-000 | Error no previsto en la app |
| UC-APP-001 | El teléfono no tiene conexión |
| UC-APP-002 | No se pudo conectar con el servidor (DNS, TLS, servidor caído) |
| UC-APP-003 | El servidor tardó demasiado en responder |
| UC-APP-004 | La sesión venció y no se pudo renovar |
| UC-APP-005 | La respuesta del servidor no se pudo interpretar |
| UC-APP-006 | No se pudo abrir el checkout de Mercado Pago |
| UC-FOR-001 | El foro rechazó la operación (el mensaje es el del foro) |
| UC-HTTP-xxx | Respuesta HTTP con error que no trae código propio |
