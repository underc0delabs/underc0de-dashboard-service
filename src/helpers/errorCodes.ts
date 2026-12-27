import { randomBytes } from "node:crypto";

/**
 * Códigos de error propios: UC-<ÁREA>-<NÚMERO>.
 *
 * Cada respuesta de error lleva `code` (qué pasó) y `ref` (cuál de todas las veces):
 * con la ref se encuentra la línea exacta en el log del servidor ("[ERR <ref>]"),
 * incluido el stack de los 500.
 *
 * Si un error no tiene código específico, se arma uno genérico con el área de la
 * ruta y el status HTTP (por ejemplo UC-RAF-404 para /raffles).
 */
export const ERROR_CODES = {
  // Sesión y permisos
  AUTH_NO_TOKEN: "UC-AUTH-001", // la petición no trae token
  AUTH_BAD_PREFIX: "UC-AUTH-002", // falta "Bearer "
  AUTH_INVALID_TOKEN: "UC-AUTH-003", // token inválido (firma, formato, foro lo rechazó)
  AUTH_EXPIRED: "UC-AUTH-004", // token vencido
  AUTH_CLAIM_MISMATCH: "UC-AUTH-005", // X-User-Id no es el dueño del token
  AUTH_WRONG_CREDENTIALS: "UC-AUTH-006", // usuario o contraseña incorrectos (también si el usuario no existe)
  AUTH_ROLE_FORBIDDEN: "UC-AUTH-007", // rol del panel sin acceso a esa sección (p. ej. Gestion fuera de /gestion) (403)
  AUTH_RATE_LIMITED: "UC-AUTH-429", // demasiados intentos de login desde la misma IP
  AUTH_NOT_CONFIGURED: "UC-AUTH-500", // el servidor no tiene secretos de JWT
  // Pedido mal formado
  REQ_INVALID_ID: "UC-REQ-001",
  // Usuarios
  USR_NOT_FOUND: "UC-USR-001",
  USR_NOT_ACTIVE: "UC-USR-002",
  USR_CREATE_FROM_PANEL: "UC-USR-003", // el panel debe usar Alta miembro
  USR_SIGNUP_MISSING_FIELDS: "UC-USR-004", // alta sin nombre o apellido
  USR_INVALID_BIRTHDAY: "UC-USR-005", // fecha de nacimiento inválida o fuera de rango (10 a 100 años)
  FCM_USER_NOT_FOUND: "UC-FCM-001", // token push antes de que exista el usuario
  FCM_INVALID_TOKEN: "UC-FCM-002", // lo que llegó no tiene forma de token FCM (p. ej. un JWT)
  // Login con Google / Apple
  SSO_DISABLED: "UC-SSO-001", // proveedor apagado o sin configurar en el servidor
  SSO_INVALID_TOKEN: "UC-SSO-002", // el ID token no es válido (firma, audiencia, vencido)
  SSO_EMAIL_NOT_VERIFIED: "UC-SSO-003", // el proveedor no da un email verificado
  SSO_NO_FORUM_ACCOUNT: "UC-SSO-004", // no hay cuenta del foro con ese email: crearla
  SSO_FORUM_ACCOUNT_BLOCKED: "UC-SSO-005", // la cuenta del foro está baneada o sin activar
  SSO_FORUM_UNAVAILABLE: "UC-SSO-006", // no se pudo consultar la base del foro
  SSO_FORUM_EMAIL_UNVERIFIED: "UC-SSO-007", // la cuenta del foro con ese email no tiene el email probado: vincular con contraseña
  SSO_PROVIDER_UNAVAILABLE: "UC-SSO-008", // no se pudieron leer las claves públicas de Google/Apple
  SSO_LINK_SESSION_INVALID: "UC-SSO-009", // la sesión del foro para vincular no es válida o no es reciente
  SSO_ALREADY_LINKED: "UC-SSO-010", // la cuenta de Google/Apple ya está vinculada a otra cuenta del foro
  // Notificaciones
  NTF_NOT_FOUND: "UC-NTF-001", // la notificación no existe o no es del usuario
  NTF_INVALID_PAYLOAD: "UC-NTF-002", // título/cuerpo/tipo/targetId inválidos
  NTF_INVALID_AUDIENCE: "UC-NTF-003", // audiencia inválida
  NTF_INVALID_PREFERENCES: "UC-NTF-004", // preferencias con claves o valores inválidos
  // Suscripciones / Mercado Pago
  SUB_NOT_FOUND: "UC-SUB-001",
  SUB_LINK_FAILED: "UC-SUB-002", // no se pudo vincular la suscripción (respuesta genérica, sin oráculo)
  MP_EMAIL_INVALID: "UC-MP-001", // formato de email inválido
  MP_EMAIL_IS_COLLECTOR: "UC-MP-002", // pusieron el email de la cuenta que cobra
  MP_API_ERROR: "UC-MP-003", // Mercado Pago rechazó o falló la creación
  MP_PRICE_NOT_CONFIGURED: "UC-MP-004", // falta MERCADO_PAGO_PRICE
  MP_NO_EMAIL: "UC-MP-005", // el usuario no tiene ningún email para pagar
  // Perfil profesional
  PRO_INVALID: "UC-PRO-001", // algún campo del perfil profesional no pasó la validación
  // Foro: guardados, seguidos y feed
  FRM_INVALID_TOPIC: "UC-FRM-001", // topicId inválido o datos del tema mal formados
  FRM_LIMIT_REACHED: "UC-FRM-002", // se llegó al máximo de temas guardados/seguidos
  // Foro: secciones, búsqueda y lectura (forumBrowse)
  FRM_INVALID_QUERY: "UC-FRM-003", // ?q= falta, no es texto o no tiene entre 3 y 100 caracteres
  FRM_INVALID_BOARD: "UC-FRM-004", // ?board= no es un id numérico
  FRM_INVALID_PAGE: "UC-FRM-005", // ?page= fuera de rango
  FRM_INVALID_SORT: "UC-FRM-006", // ?sort= no es recent ni unanswered
  FRM_NOT_FOUND: "UC-FRM-007", // sección o tema inexistente, no aprobado o no público
  FRM_UNAVAILABLE: "UC-FRM-503", // la base del foro no está configurada o no respondió
  // Gamificación
  GAM_INVALID_MONTH: "UC-GAM-001", // ?month= no es YYYY-MM válido o es futuro
  GAM_INVALID_USER_ID: "UC-GAM-002", // :id de /users/:id/badges no es numérico
  // Reto del día
  CHL_INVALID_FLAG: "UC-CHL-001", // flag vacío, no es texto o supera el largo máximo
  CHL_NO_ATTEMPTS_LEFT: "UC-CHL-002", // ya usó los intentos del día
  CHL_ALREADY_SOLVED: "UC-CHL-003", // ya resolvió el reto de hoy
  CHL_DAY_CHANGED: "UC-CHL-004", // la app mandó un día que ya no es hoy
  CHL_NOT_AVAILABLE: "UC-CHL-005", // no hay retos cargados
  CHL_INVALID_HINT: "UC-CHL-006", // la pista pedida no existe
  CHL_HINT_ORDER: "UC-CHL-007", // la pista 2 requiere la 1
  CHL_PUBLIC_ORIGIN: "UC-CHL-008", // intento web desde un origen no permitido
  CHL_NOT_CONFIGURED: "UC-CHL-503", // falta CHALLENGE_FLAG_SECRET en el servidor
  // Credencial en Wallet
  WAL_APPLE_NOT_CONFIGURED: "UC-WAL-001", // faltan variables de entorno de Apple Wallet
  WAL_GOOGLE_NOT_CONFIGURED: "UC-WAL-002", // faltan variables de entorno de Google Wallet
  WAL_SIGNING_FAILED: "UC-WAL-003", // certificado/clave ilegible o la firma del pase falló
  WAL_DOWNLOAD_LINK_INVALID: "UC-WAL-004", // link de descarga del pase vencido o ya usado
  WAL_UPDATES_DISABLED: "UC-WAL-005", // web service de actualizaciones de PassKit apagado
  WAL_MEMBER_ONLY: "UC-WAL-006", // la credencial es de cuentas de la app: no aplica a tokens del panel
  // Vínculo manual cuenta de la app ↔ miembro del foro (panel / CLI)
  LNK_INVALID_ID: "UC-LNK-001", // id de la cuenta o id_member mal formado
  LNK_USER_NOT_FOUND: "UC-LNK-002", // no existe la cuenta de la app
  LNK_MEMBER_NOT_FOUND: "UC-LNK-003", // no existe el miembro del foro (o su registro está incompleto)
  LNK_MEMBER_INACTIVE: "UC-LNK-004", // el miembro del foro no está activado (is_activated <> 1)
  LNK_USER_ALREADY_LINKED: "UC-LNK-005", // la cuenta ya tiene un miembro del foro
  LNK_MEMBER_ALREADY_LINKED: "UC-LNK-006", // el miembro ya está vinculado a otra cuenta
  LNK_CHANGED: "UC-LNK-007", // otro pedido vinculó o desvinculó en el medio: recargar
  LNK_NOT_LINKED: "UC-LNK-008", // la cuenta no tiene vínculo para desvincular
  LNK_FORUM_UNAVAILABLE: "UC-LNK-503", // la base del foro no está configurada o no respondió
  // Mensajes privados (PMs del foro desde la app)
  MSG_FORUM_NOT_LINKED: "UC-MSG-001", // la cuenta no tiene miembro del foro vinculado (409)
  MSG_INVALID_MEMBER: "UC-MSG-002", // :forumMemberId o ?before= mal formado, o es uno mismo
  MSG_NOT_FRIENDS: "UC-MSG-003", // no se le puede escribir (no existe en el foro, es uno mismo o hay bloqueo) (403)
  MSG_NEW_CONVERSATIONS_LIMIT: "UC-MSG-007", // tope diario de conversaciones nuevas con no amigos (429)
  MSG_RECIPIENT_REJECTS: "UC-MSG-004", // el destinatario no recibe PMs de quien escribe (ignorado en el foro)
  MSG_INVALID_BODY: "UC-MSG-005", // mensaje vacío, no es texto o supera 5000 caracteres
  MSG_FORUM_FORBIDDEN: "UC-MSG-006", // la cuenta del foro está baneada o sin permiso pm_send (403)
  MSG_SEND_FAILED: "UC-MSG-502", // api-foro no pudo guardar el PM
  MSG_UNAVAILABLE: "UC-MSG-503", // la base del foro no está configurada o no respondió
  // Feed social (src/modules/feed, documentacion/contrato-feed.md)
  FEED_INVALID_INPUT: "UC-FEED-001", // texto vacío, largo de más, caracteres de control o campos mal formados
  FEED_INVALID_ID: "UC-FEED-002", // :id o userId mal formado
  FEED_INVALID_CURSOR: "UC-FEED-003", // ?cursor= o ?limit= inválidos
  FEED_INVALID_IMAGE: "UC-FEED-004", // falta la imagen o no es jpeg/png/gif/webp (magic bytes)
  FEED_IMAGE_TOO_LARGE: "UC-FEED-005", // la imagen supera 10 MB (413)
  FEED_INVALID_UPLOADS: "UC-FEED-006", // uploadIds de otro usuario, ya usados, inexistentes o más de 4
  FEED_SHARE_OWN: "UC-FEED-007", // no se puede compartir una publicación propia
  FEED_INVALID_REACTION: "UC-FEED-008", // reacción distinta de up | fire | wow | ok
  FEED_INVALID_REPORT: "UC-FEED-009", // targetType, reason o note inválidos
  FEED_REPORT_OWN: "UC-FEED-010", // no se puede reportar contenido propio
  FEED_INVALID_SEARCH: "UC-FEED-011", // ?q= de menos de 2 o más de 50 caracteres
  FEED_INVALID_URL: "UC-FEED-012", // url de vista previa ausente o de más de 2048 caracteres
  FEED_INVALID_BAN: "UC-FEED-013", // userId, days o reason de la suspensión inválidos
  FEED_NOT_MODERATOR: "UC-FEED-014", // la ruta /feed/mod/* exige ser moderador del feed (403)
  FEED_MOD_PROTECTED: "UC-FEED-015", // un moderador no modera a otro moderador desde la app (403; lo hace un admin del panel)
  FEED_NOT_FOUND: "UC-FEED-404", // no existe, no es visible para quien pide o no es suyo (no se revela cuál)
  FEED_NOT_LINKED: "UC-FEED-401", // para escribir hace falta la cuenta del foro vinculada (403)
  FEED_BANNED: "UC-FEED-403", // suspendido del feed (403, con `until`)
  FEED_CANNOT_RESTORE: "UC-FEED-409", // restaurar algo borrado (las imágenes de Imgur ya no existen)
  FEED_RATE_LIMITED: "UC-FEED-429", // límite por usuario
  FEED_IMAGE_UPLOAD_FAILED: "UC-FEED-502", // Imgur rechazó o no respondió con ningún client id
  FEED_IMAGE_NOT_CONFIGURED: "UC-FEED-503", // falta IMGUR_CLIENT_IDS
  // Alta desde el panel
  ADM_FORUM_DUPLICATE: "UC-ADM-001", // el usuario o el email ya existen en el foro: confirmar
  // Usuarios del panel (/admin-users)
  ADM_INVALID_INPUT: "UC-ADM-002", // nombre, email, usuario, contraseña o rol inválidos
  ADM_FORBIDDEN_TARGET: "UC-ADM-003", // esa cuenta o ese rol no los puede administrar tu rol (403)
  ADM_SELF_PROTECTED: "UC-ADM-004", // no podés borrarte, desactivarte ni quitarte el rol de administrador
  ADM_LAST_ADMIN: "UC-ADM-005", // es el último Admin activo: no se puede borrar, desactivar ni bajar de rol
  ADM_DUPLICATE: "UC-ADM-006", // el email o el usuario ya los usa otra cuenta del panel (409)
  ADM_WRONG_CURRENT_PASSWORD: "UC-ADM-007", // para cambiar tu contraseña hace falta la actual correcta
  ADM_NOT_FOUND: "UC-ADM-404", // la cuenta del panel no existe
  ADM_IN_USE: "UC-ADM-409", // no se puede borrar: tiene registros asociados (p. ej. notificaciones que creó); desactivarla
  // Gestión interna (/gestion: staff, áreas)
  GES_INVALID_INPUT: "UC-GES-001", // datos obligatorios faltantes o con formato inválido
  GES_INVALID_REFERENCE: "UC-GES-002", // un área o encargado elegido no existe
  GES_NOT_FOUND: "UC-GES-404", // el registro no existe
  GES_IN_USE: "UC-GES-409", // no se puede borrar: tiene registros asociados
  GES_MEMBER_TAKEN: "UC-GES-003", // esa cuenta de la app ya está vinculada a otro integrante del staff
  // Gestión: institutos, tipos de donación, proveedores, speakers y merchandising
  GCA_INVALID_INPUT: "UC-GCA-001", // datos obligatorios faltantes o con formato inválido
  GCA_INVALID_REFERENCE: "UC-GCA-002", // el responsable elegido no existe en el staff
  GCA_NOT_FOUND: "UC-GCA-404", // el registro no existe
  GCA_IN_USE: "UC-GCA-409", // no se puede borrar: tiene registros asociados
  // Gestión: empresas (/gestion/empresas)
  GEM_INVALID_INPUT: "UC-GEM-001", // nombre, encargado, teléfono, web, Instagram o tipo de donación inválidos
  GEM_INVALID_REFERENCE: "UC-GEM-002", // el tipo de donación elegido no existe
  GEM_NOT_FOUND: "UC-GEM-404", // la empresa no existe
  GEM_IN_USE: "UC-GEM-409", // no se puede borrar: tiene pasantías asociadas
  // Gestión: pasantes (/gestion/pasantes)
  GPS_INVALID_INPUT: "UC-GPS-001", // nombre, teléfono, email o tipo de práctica inválidos
  GPS_INVALID_REFERENCE: "UC-GPS-002", // la institución elegida no existe
  GPS_NOT_FOUND: "UC-GPS-404", // el pasante no existe
  GPS_IN_USE: "UC-GPS-409", // no se puede borrar: tiene pasantías asociadas
  // Gestión: pasantías (/gestion/pasantias)
  GPN_INVALID_INPUT: "UC-GPN-001", // pasante, empresa, fechas o modalidad inválidos
  GPN_INVALID_REFERENCE: "UC-GPN-002", // el pasante o la empresa elegidos no existen
  GPN_NOT_FOUND: "UC-GPN-404", // la pasantía no existe
  // Gestión: publicaciones (/gestion/publicaciones)
  GPB_INVALID_INPUT: "UC-GPB-001", // título, medios, estado o fecha inválidos
  GPB_NOT_FOUND: "UC-GPB-404", // la publicación no existe
  // Eventos fusionados (app + gestión: /gestion/eventos, /admin/events)
  GEV_INVALID_INPUT: "UC-GEV-001", // título, tipo, fechas, horas o modalidad inválidos
  GEV_INVALID_REFERENCE: "UC-GEV-002", // el staff, merchandising o speaker elegido no existe
  GEV_LOCKED: "UC-GEV-403", // evento publicado en la app (o de gestión): solo Admin cambia sus datos públicos o lo borra
  GEV_NOT_FOUND: "UC-GEV-404", // el evento no existe
  // Gestión: archivos adjuntos (logo, contrato, CV, flyer)
  GAR_UPLOAD_FAILED: "UC-GAR-001", // el archivo llegó vacío o cortado
  GAR_TOO_LARGE: "UC-GAR-002", // supera el máximo (logo 2 MB; contrato, CV y flyer 5 MB)
  GAR_BAD_EXTENSION: "UC-GAR-003", // extensión no permitida para ese adjunto
  GAR_BAD_CONTENT: "UC-GAR-004", // el contenido no coincide con la extensión
  GAR_UNEXPECTED_FIELD: "UC-GAR-005", // campo de archivo desconocido o más de un archivo por campo
  GAR_LINK_INVALID: "UC-GAR-403", // enlace de descarga vencido o con firma inválida
  GAR_NOT_FOUND: "UC-GAR-404", // el registro no tiene ese archivo o no está en el disco
  GAR_STORAGE_FAILED: "UC-GAR-500", // no se pudo guardar el archivo en el servidor
  // Underc0de Day: tareas, imágenes de tareas, base de conocimiento y asistente IA (/ucday/...)
  UDY_TAR_INVALID: "UC-UDY-101", // tarea, columna o comentario con datos faltantes o inválidos
  UDY_TAR_REFERENCE: "UC-UDY-102", // la columna o el responsable elegido no es de la edición
  UDY_TAR_CONFLICT: "UC-UDY-103", // no se puede borrar la columna (tiene tarjetas o es la última)
  UDY_TAR_NOT_FOUND: "UC-UDY-104", // la tarea, columna, comentario o imagen no existe en la edición
  UDY_IMG_UPLOAD_FAILED: "UC-UDY-201", // no llegó la imagen
  UDY_IMG_TOO_LARGE: "UC-UDY-202", // la imagen supera los 3 MB
  UDY_IMG_BAD_FORMAT: "UC-UDY-203", // no es JPG, PNG, GIF ni WEBP (por contenido)
  UDY_IMG_LINK_INVALID: "UC-UDY-204", // enlace de imagen vencido o con firma inválida
  UDY_KB_INVALID: "UC-UDY-301", // archivo de la base de conocimiento no soportado o vacío
  UDY_KB_TOO_LARGE: "UC-UDY-302", // supera los 12 MB (archivo) o el máximo de texto
  UDY_KB_NO_TEXT: "UC-UDY-303", // no se pudo extraer texto (PDF escaneado, docx roto)
  UDY_ASI_INVALID: "UC-UDY-501", // pregunta vacía o demasiado larga
  UDY_ASI_NOT_CONFIGURED: "UC-UDY-502", // falta la API key de Claude en el servidor
  UDY_ASI_LIMIT: "UC-UDY-503", // se alcanzó el tope de gasto mensual o de consultas por hora
  UDY_ASI_UPSTREAM: "UC-UDY-504", // la API de Claude falló o no respondió
  // Underc0de Intelligence (/gestion/intel: analítica del foro, agentes, MCP)
  INT_DISABLED: "UC-INT-001", // el módulo está desactivado (INTEL_HABILITADO=false)
  INT_ACTION_REJECTED: "UC-INT-002", // la acción no se puede hacer en el estado actual (ciclo de vida, topes, validación)
  INT_UNKNOWN_SECTION: "UC-INT-003", // sección o acción desconocida
  INT_NOT_FOUND: "UC-INT-404", // recomendación, borrador, cambio, informe o token inexistente
  INT_CONFLICT: "UC-INT-409", // el registro cambió mientras tanto (otro admin o un agente)
  INT_UPSTREAM: "UC-INT-502", // falló el puente del foro, Google, el MCP del foro o la API de Claude
  // Underc0de Day (/ucday: backoffice del evento, por edición)
  UDY_INVALID_INPUT: "UC-UDY-001", // datos obligatorios faltantes o con formato inválido
  UDY_INVALID_REFERENCE: "UC-UDY-002", // la empresa, nivel, área o persona elegida no existe en esa edición
  UDY_BAD_IMAGE: "UC-UDY-003", // logo: formato no permitido, más de 3 MB o no es una imagen
  UDY_IMPORT: "UC-UDY-004", // importación: archivo sin filas, sin columnas reconocidas o demasiado grande
  UDY_DOLAR: "UC-UDY-005", // cotización: modo manual, o no se pudo consultar DolarApi / Bluelytics
  UDY_LINK_INVALID: "UC-UDY-403", // enlace del logo vencido o con firma inválida
  UDY_NOT_FOUND: "UC-UDY-404", // la edición, el módulo o el registro no existe
  UDY_IN_USE: "UC-UDY-409", // no se puede borrar: la edición tiene datos cargados
  UDY_STORAGE: "UC-UDY-500", // no se pudo guardar el archivo en el servidor
  // Interno
  SRV_INTERNAL: "UC-SRV-500",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Error con código propio y status HTTP. */
export class CodedError extends Error {
  constructor(
    public readonly code: ErrorCode | string,
    message: string,
    public readonly status: number = 400,
    name = "CodedError"
  ) {
    super(message);
    this.name = name;
  }
}

/** Código por nombre de excepción, para las que ya existían. */
export const CODE_BY_ERROR_NAME: Record<string, string> = {
  UserNotExistException: ERROR_CODES.USR_NOT_FOUND,
  UserNotActiveException: ERROR_CODES.USR_NOT_ACTIVE,
  WrongCredentialsException: ERROR_CODES.AUTH_WRONG_CREDENTIALS,
  InvalidIdException: ERROR_CODES.REQ_INVALID_ID,
  SubscriptionPlanNotExistException: ERROR_CODES.SUB_NOT_FOUND,
};

export const isUcCode = (value: unknown): value is string =>
  typeof value === "string" && /^UC-[A-Z0-9]+-[A-Z0-9]+$/.test(value);

export const newErrorRef = (): string => randomBytes(3).toString("hex");

/** Área a partir de la ruta: /api/v1/raffles/3 -> RAF. */
export const areaFromPath = (path: string): string => {
  const clean = (path || "").split("?")[0];
  const parts = clean.split("/").filter(Boolean);
  const start = parts[0] === "api" ? (parts[1]?.startsWith("v") ? 2 : 1) : 0;
  const segment = parts[start] ?? "gen";
  const letters = segment.replace(/[^a-zA-Z]/g, "").toUpperCase();
  return (letters || "GEN").slice(0, 3);
};

export const defaultErrorCode = (path: string, status: number): string =>
  `UC-${areaFromPath(path)}-${status}`;

/** Errores que no deben llegar tal cual al usuario (pueden filtrar SQL o detalles internos). */
const INTERNAL_ERROR_NAME = /^(Sequelize|AxiosError|TypeError|ReferenceError|SyntaxError|RangeError)/;

export const isInternalError = (error: unknown): boolean => {
  const name = (error as any)?.name;
  return typeof name === "string" && INTERNAL_ERROR_NAME.test(name);
};

export const resolveErrorCode = (error: unknown): string | undefined => {
  const own = (error as any)?.code;
  if (isUcCode(own)) return own;
  const name = (error as any)?.name;
  return typeof name === "string" ? CODE_BY_ERROR_NAME[name] : undefined;
};
