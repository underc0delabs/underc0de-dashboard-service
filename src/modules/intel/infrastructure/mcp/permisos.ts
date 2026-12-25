import { normalizeAdminRole } from "../../../adminUsers/core/domain/adminRoles.js";
import { INTEL_PAGES, PERMISSION_KEYS, effectivePermissions } from "../../../adminUsers/core/domain/permissions.js";

/**
 * Permisos del servidor MCP: un token actúa como la cuenta del panel que lo creó (pedido del dueño:
 * "el MCP debería tener los mismos permisos que tiene el usuario a la plataforma").
 *
 * - En cada llamada se leen los permisos ACTUALES de esa cuenta (adminUsers/core/domain/permissions.ts;
 *   Admin = todo). Sacarle un permiso hace desaparecer al instante las herramientas que lo usan;
 *   desactivar o borrar la cuenta deja el token sin valor (ver tokens.ts).
 * - Cada herramienta declara qué permisos del panel la habilitan (alcanza con uno): los de la página
 *   del panel que muestra esos mismos datos o hace esa misma acción. Las de Intelligence, por página
 *   (PAGINAS_INTEL); las de datos, en datos/. SOLO_ADMIN = solo una cuenta Admin (datos que el panel
 *   no le muestra a nadie más).
 * - Escritura: además del permiso de la página, el token tiene que haberse creado "con escritura".
 *
 * No hay alcances propios del token: lo que la cuenta ve en el panel es lo que ve su token.
 */

/** Marca de herramienta solo para Admin (no es un permiso del panel: ninguna cuenta la tiene en su lista). */
export const SOLO_ADMIN = "solo-admin";

export type CuentaMcp = { rol?: unknown; permisos?: unknown; accesoUcday?: unknown };

/** Permisos efectivos de la cuenta dueña del token. */
export type PermisosMcp = { readonly admin: boolean; readonly claves: ReadonlySet<string> };

export const permisosDeCuenta = (c: CuentaMcp | null | undefined): PermisosMcp => {
  // Igual que el panel: un rol que no se reconoce no tiene nada; "admin" en cualquier forma es Admin.
  const rol = c ? normalizeAdminRole(c.rol) : null;
  if (!c || !rol) return { admin: false, claves: new Set() };
  if (rol === "Admin") return { admin: true, claves: new Set(PERMISSION_KEYS) };
  return { admin: false, claves: new Set(effectivePermissions({ ...c, rol })) };
};

/** ¿La cuenta tiene este permiso? (Admin: todos, incluido SOLO_ADMIN.) */
export const tiene = (p: PermisosMcp, clave: string): boolean => (clave === SOLO_ADMIN ? p.admin : p.admin || p.claves.has(clave));

export const tieneAlguno = (p: PermisosMcp, claves: readonly string[]): boolean => claves.some((k) => tiene(p, k));

/** Secciones del panel con datos que leen las herramientas de datos (resumen_general pide alguna). */
export const PERMISOS_DATOS: readonly string[] = [
  "dashboard",
  "metricas",
  "usuarios",
  "alta-miembro",
  "cumpleanos",
  "whatsapp-bot",
  "notificaciones",
  "mails",
  "feed",
  "comercios",
  "categorias",
  "sorteos",
  "bingo",
  "eventos",
  "eventos-gestion",
  "ucday",
  ...PERMISSION_KEYS.filter((k) => k.startsWith("gestion-")),
];

const I = (...paginas: string[]): readonly string[] => [...paginas.map((p) => `intel-${p}`), "intel-agentes"];

/**
 * Herramienta de Intelligence → páginas del panel que la habilitan (alcanza con una). Cada lista es la
 * página que muestra esos datos (o hace esa acción) más "intel-agentes": esa página lanza agentes que
 * usan todas las herramientas, incluidas las de escritura (por eso solo la da un Admin).
 * Las de escritura que en el panel solo hacen los agentes (proponer cambios, crear recomendaciones,
 * registrar ejecuciones, agregar análisis) quedan solo con "intel-agentes".
 * Una herramienta que no figure acá queda solo para Admin (lo controla un test).
 */
export const PAGINAS_INTEL: Readonly<Record<string, readonly string[]>> = {
  forum_get_overview: I("resumen", "actividad"),
  forum_get_top_topics: I("temas", "resumen"),
  forum_get_top_posters: I("usuarios"),
  forum_get_activity_by_day: I("actividad", "resumen"),
  forum_get_activity_by_month: I("actividad"),
  forum_get_activity_by_hour: I("horarios", "actividad"),
  forum_get_board_statistics: I("actividad", "resumen"),
  forum_get_topic_details: I("temas"),
  forum_search_topics: I("temas"),
  forum_get_errors: I("errores"),
  forum_get_topic_source: I("cambios", "plan"),
  forum_get_board_source: I("cambios", "plan"),
  analytics_get_daily_traffic: I("analytics"),
  analytics_get_hourly_traffic: I("analytics", "horarios"),
  analytics_get_top_pages: I("analytics"),
  analytics_get_acquisition_channels: I("analytics"),
  analytics_get_devices: I("analytics"),
  analytics_get_engagement: I("analytics"),
  gsc_get_top_queries: I("search"),
  gsc_get_top_pages: I("search"),
  gsc_get_low_ctr_pages: I("search"),
  gsc_get_query_opportunities: I("search"),
  gsc_get_performance_trends: I("search"),
  content_find_gaps: I("oportunidades"),
  content_analyze_topic: I("oportunidades"),
  content_list_opportunities: I("oportunidades"),
  content_create_opportunity: I(),
  // Borradores: el Estudio de contenido edita, cambia de estado (y aprueba y publica, que el MCP no hace).
  // Crear un borrador nuevo lo hace el agente redactor (el Estudio edita los que ya existen).
  content_generate_draft: I(),
  content_update_draft: I("estudio"),
  content_advance_draft: I("estudio"),
  content_list_drafts: I("estudio"),
  content_get_draft: I("estudio"),
  content_review_draft: I(),
  recommendations_list: I("recomendaciones", "seo", "plan"),
  recommendations_get: I("recomendaciones", "seo", "plan"),
  recommendations_generate: I(),
  agents_list_runs: I(),
  agents_run_start: I(),
  agents_run_finish: I(),
  site_inspect: I("seo", "plan"),
  reports_get_latest: I("informes", "resumen"),
  reports_add_analysis: I(),
  changes_start: I(),
  changes_add_action: I(),
  changes_submit: I(),
};

/** Páginas de una herramienta de Intelligence (las desconocidas: solo Admin). */
export const paginasIntel = (nombre: string): readonly string[] =>
  Object.prototype.hasOwnProperty.call(PAGINAS_INTEL, nombre) ? PAGINAS_INTEL[nombre] : [SOLO_ADMIN];

export { INTEL_PAGES };
