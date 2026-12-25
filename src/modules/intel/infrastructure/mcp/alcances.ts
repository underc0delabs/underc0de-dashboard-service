import { PERMISSIONS, effectivePermissions } from "../../../adminUsers/core/domain/permissions.js";

/**
 * Alcances (scopes) de los tokens del servidor MCP, montados sobre los permisos por sección del
 * panel (adminUsers/core/domain/permissions.ts): un token puede consultar una sección del panel
 * solo si se le dio ese permiso, y solo mientras la cuenta que lo creó lo siga teniendo.
 *
 * Columna intel_mcp_tokens.alcances (claves separadas por coma):
 *   intel           → las herramientas de Underc0de Intelligence (foro, GA4, Search Console…). Es lo
 *                     único que tienen los tokens creados antes de esta versión: nunca se amplían solos.
 *                     (Para que el token valga, la cuenta creadora ya tiene que cubrir todo Intelligence.)
 *   <permiso>       → una sección de datos del panel: dashboard, metricas, usuarios, alta-miembro, cumpleanos,
 *                     whatsapp-bot, notificaciones, mails, feed, comercios, categorias, sorteos, bingo,
 *                     eventos, eventos-gestion, ucday y gestion-* (las mismas claves del panel).
 *   pii             → marca propia del MCP: sin ella, teléfonos, emails, nacimientos, contactos y
 *                     detalle de pagos salen enmascarados. Solo la da un Admin.
 *
 * Alcances efectivos = los guardados ∩ los que la cuenta creadora puede dar HOY (Admin: todos;
 * el resto: sus permisos efectivos, sin pii). Sacarle un permiso a la cuenta corta el token al instante.
 */

/** Secciones del panel con datos que el MCP puede consultar (todas de solo lectura). */
export const PERMISOS_DATOS = [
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
  "gestion-dashboard",
  "gestion-calendario",
  "gestion-staff",
  "gestion-areas",
  "gestion-empresas",
  "gestion-tipos-donacion",
  "gestion-pasantes",
  "gestion-institutos",
  "gestion-pasantias",
  "gestion-proveedores",
  "gestion-speakers",
  "gestion-merchandising",
  "gestion-publicaciones",
] as const;

export const ALCANCES: readonly string[] = ["intel", ...PERMISOS_DATOS, "pii"];
export type Alcance = string;
const CONOCIDOS = new Set(ALCANCES);

const ETIQUETAS = new Map(PERMISSIONS.map((p) => [p.key, { label: p.label, area: p.area as string }]));

/** Para el formulario del panel: clave, etiqueta y grupo. */
export const alcanceInfo = (a: string): { clave: string; descripcion: string; area: string } => {
  if (a === "intel") return { clave: a, descripcion: "Herramientas de Intelligence (foro, analítica, recomendaciones)", area: "Intelligence" };
  if (a === "pii") return { clave: a, descripcion: "Datos personales (teléfono, email, nacimiento, contacto, pagos)", area: "Datos personales" };
  const e = ETIQUETAS.get(a);
  return { clave: a, descripcion: e?.label ?? a, area: e?.area ?? "Otros" };
};

export const esAlcance = (v: unknown): v is Alcance => typeof v === "string" && CONOCIDOS.has(v);

/** Texto de la base ("intel,usuarios") o lista → lista en orden canónico, sin repetidos ni desconocidos. */
export const parseAlcances = (v: unknown): Alcance[] => {
  const partes = typeof v === "string" ? v.split(",") : Array.isArray(v) ? v : [];
  const set = new Set<string>();
  for (const p of partes) {
    const s = typeof p === "string" ? p.trim().toLowerCase() : "";
    if (esAlcance(s)) set.add(s);
  }
  return ALCANCES.filter((a) => set.has(a));
};

export const serializarAlcances = (a: readonly string[]): string => parseAlcances([...a]).join(",");

export type CuentaCreadora = { rol?: unknown; permisos?: unknown; accesoUcday?: unknown };

/**
 * Alcances que una cuenta del panel puede dar. "intel" lo da cualquiera que pueda crear tokens
 * (crear y mantener vigente un token ya exige cubrir todo Intelligence, ver tokens.ts).
 */
export const alcancesDeCuenta = (c: CuentaCreadora): Set<Alcance> => {
  if (String(c.rol ?? "") === "Admin") return new Set(ALCANCES);
  const mios = new Set(effectivePermissions(c));
  return new Set(["intel", ...PERMISOS_DATOS.filter((k) => mios.has(k))]);
};

/** Alcances que valen hoy: los del token que la cuenta creadora todavía puede dar. */
export const alcancesEfectivos = (delToken: unknown, creador: CuentaCreadora): Set<Alcance> => {
  const puede = alcancesDeCuenta(creador);
  return new Set(parseAlcances(delToken).filter((a) => puede.has(a)));
};

/** ¿Tiene al menos un alcance de datos (cualquier sección, sin contar intel ni pii)? */
export const tieneDatos = (alcances: ReadonlySet<Alcance>): boolean => [...alcances].some((a) => a !== "intel" && a !== "pii");
