/**
 * Permisos del panel: uno por página (sección) del panel.
 *
 * - Admin (AdminUsers.rol = "Admin") puede todo, siempre. No usa la lista.
 * - Cualquier otra cuenta ve SOLO las secciones de su lista (AdminUsers.permisos).
 * - Los roles de antes (Editor, GestionAdmin, Gestion, UcDay) quedan como plantillas (PRESETS):
 *   un conjunto de permisos con nombre. `rol` queda como etiqueta de la plantilla de origen.
 *
 * Cada permiso cubre la página y sus rutas de la API (ver middlewares/panelRoutePermissions.ts).
 * Una ruta del panel sin permiso asignado es solo de Admin (se niega por defecto).
 *
 * Guardado (PG 9.2): AdminUsers.permisos es TEXT con las claves separadas por coma, validadas
 * contra PERMISSION_KEYS al escribir y filtradas al leer (una clave desconocida nunca da acceso).
 * Se eligió una columna y no una tabla intermedia porque los permisos siempre se leen junto con
 * la cuenta (el jwtValidator ya lee la fila en cada request) y no hace falta consultarlos al revés.
 * NULL = sin lista propia: se usa la plantilla de `rol` (cuentas que crean los importadores).
 * `accesoUcday` (columna de antes) suma "ucday" y se mantiene igual a la lista al guardar.
 */

export type PermissionArea =
  | "General"
  | "Miembros"
  | "Comunicación"
  | "Comunidad"
  | "Beneficios"
  | "Actividades"
  | "Eventos"
  | "Gestión"
  | "Intelligence"
  | "Configuración";

export type PermissionDef = { key: string; label: string; area: PermissionArea };

const intel = (key: string, label: string): PermissionDef => ({ key: `intel-${key}`, label, area: "Intelligence" });
const ges = (key: string, label: string): PermissionDef => ({ key: `gestion-${key}`, label, area: "Gestión" });

/** En el orden del menú. La clave es el id de la página en el panel (data-page / NAV id). */
export const PERMISSIONS: readonly PermissionDef[] = [
  { key: "dashboard", label: "Dashboard", area: "General" },
  { key: "metricas", label: "Métricas", area: "General" },
  { key: "usuarios", label: "Usuarios", area: "Miembros" },
  { key: "alta-miembro", label: "Alta miembro", area: "Miembros" },
  { key: "cumpleanos", label: "Cumpleaños", area: "Miembros" },
  { key: "whatsapp-bot", label: "Bot de WhatsApp", area: "Comunicación" },
  { key: "notificaciones", label: "Notificaciones push", area: "Comunicación" },
  { key: "mails", label: "Mails", area: "Comunicación" },
  { key: "feed", label: "Feed", area: "Comunidad" },
  { key: "comercios", label: "Comercios", area: "Beneficios" },
  { key: "categorias", label: "Categorías", area: "Beneficios" },
  { key: "sorteos", label: "Sorteos", area: "Actividades" },
  { key: "bingo", label: "Bingo", area: "Actividades" },
  { key: "eventos", label: "Todos los eventos: calendario de la app", area: "Eventos" },
  { key: "eventos-gestion", label: "Todos los eventos: datos internos (gestión)", area: "Eventos" },
  { key: "ucday", label: "Underc0de Day", area: "Eventos" },
  ges("dashboard", "Tablero"),
  ges("calendario", "Calendario"),
  ges("staff", "Staff"),
  ges("areas", "Áreas"),
  ges("empresas", "Empresas"),
  ges("tipos-donacion", "Tipos de donación"),
  ges("pasantes", "Pasantes"),
  ges("institutos", "Institutos"),
  ges("pasantias", "Pasantías"),
  ges("proveedores", "Proveedores"),
  ges("speakers", "Speakers"),
  ges("merchandising", "Merchandising"),
  ges("publicaciones", "Publicaciones"),
  intel("plan", "Plan del mes"),
  intel("resumen", "Resumen"),
  intel("actividad", "Actividad del foro"),
  intel("horarios", "Horarios"),
  intel("temas", "Temas más vistos"),
  intel("usuarios", "Usuarios que más publican"),
  intel("errores", "Errores del foro"),
  intel("analytics", "Google Analytics"),
  intel("search", "Search Console"),
  intel("recomendaciones", "Recomendaciones"),
  intel("cambios", "Cambios en el foro"),
  intel("seo", "SEO y GEO"),
  intel("oportunidades", "Oportunidades de contenido"),
  intel("estudio", "Estudio de contenido IA"),
  intel("agentes", "Agentes"),
  intel("informes", "Informes"),
  intel("configuracion", "Configuración"),
  intel("auditoria", "Auditoría"),
  { key: "suscripcion", label: "Valor suscripción", area: "Configuración" },
  { key: "admins", label: "Usuarios admin (cuentas del panel)", area: "Configuración" },
];

export const PERMISSION_KEYS: readonly string[] = PERMISSIONS.map((p) => p.key);
const KNOWN = new Set(PERMISSION_KEYS);
export const isPermissionKey = (v: unknown): v is string => typeof v === "string" && KNOWN.has(v);

/** Administrar cuentas del panel. Solo un Admin lo da. */
export const USER_ADMIN_PERMISSION = "admins";

/**
 * Permisos que solo da (o saca) un Admin: además de su página cubren algo más delicado.
 *  - admins: administrar cuentas del panel.
 *  - alta-miembro: vincular cuentas del foro con cuentas de la app (quién entra a qué cuenta).
 *  - feed: nombrar moderadores del feed.
 *  - notificaciones / mails: envíos masivos a todos los usuarios.
 *  - intel-agentes: agentes que usan todas las herramientas de Intelligence (incluidas las de escritura).
 *  - intel-configuracion: tokens del MCP de Intelligence.
 */
export const ADMIN_ONLY_GRANTS: readonly string[] = [
  "admins",
  "alta-miembro",
  "feed",
  "notificaciones",
  "mails",
  "intel-agentes",
  "intel-configuracion",
];

export const GESTION_PAGES = PERMISSION_KEYS.filter((k) => k.startsWith("gestion-"));
export const INTEL_PAGES = PERMISSION_KEYS.filter((k) => k.startsWith("intel-"));

/**
 * Plantillas = los roles de antes, con exactamente las secciones que veía cada uno (menú y API).
 * Editor: secciones de la app que no eran de Admin. GestionAdmin: gestión, Intelligence, eventos
 * internos y cuentas del panel. Gestion: gestión y eventos internos. UcDay: Underc0de Day.
 */
export const PRESETS: Readonly<Record<"Editor" | "GestionAdmin" | "Gestion" | "UcDay", readonly string[]>> = {
  Editor: ["dashboard", "usuarios", "cumpleanos", "whatsapp-bot", "comercios", "categorias", "sorteos", "bingo", "eventos"],
  GestionAdmin: ["eventos-gestion", ...GESTION_PAGES, ...INTEL_PAGES, "admins"],
  Gestion: ["eventos-gestion", ...GESTION_PAGES],
  UcDay: ["ucday"],
};
export type PresetName = keyof typeof PRESETS;
export const PRESET_NAMES = Object.keys(PRESETS) as PresetName[];
export const isPresetName = (v: unknown): v is PresetName =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(PRESETS, v);

/** Orden canónico (el de PERMISSIONS), sin repetidos ni desconocidos. */
export const sortPermissions = (keys: Iterable<string>): string[] => {
  const set = new Set(keys);
  return PERMISSION_KEYS.filter((k) => set.has(k));
};

/** Texto guardado → lista. Lo desconocido se descarta (nunca suma acceso). null/undefined → null. */
export const parseStoredPermissions = (value: unknown): string[] | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return [];
  return sortPermissions(value.split(",").map((s) => s.trim()).filter(isPermissionKey));
};

export const serializePermissions = (keys: Iterable<string>): string => sortPermissions(keys).join(",");

/**
 * Permisos efectivos de una cuenta que NO es Admin (para Admin, ver isSuperAdmin).
 * Lista propia; si es NULL (cuenta de antes de los permisos), la plantilla de `rol` + "ucday" si
 * tiene accesoUcday. Con lista propia, accesoUcday no suma nada (es solo un espejo de "ucday").
 */
export const effectivePermissions = (record: { rol?: unknown; permisos?: unknown; accesoUcday?: unknown }): string[] => {
  const own = parseStoredPermissions(record.permisos);
  const base = own ?? (isPresetName(record.rol) ? [...PRESETS[record.rol]] : []);
  if (own === null && record.accesoUcday === true) base.push("ucday");
  return sortPermissions(base);
};

/** La plantilla cuyo conjunto es exactamente `keys` (o null si no coincide con ninguna). */
export const presetMatching = (keys: readonly string[]): PresetName | null => {
  const s = serializePermissions(keys);
  return PRESET_NAMES.find((p) => serializePermissions(PRESETS[p]) === s) ?? null;
};
