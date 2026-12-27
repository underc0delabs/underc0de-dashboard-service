import type { Request } from "express";
import { GESTION_PAGES, INTEL_PAGES, PRESETS, isPresetName } from "../modules/adminUsers/core/domain/permissions.js";

/**
 * Qué permiso del panel abre cada ruta de la API (tokens del panel que no son Admin).
 *
 * Es una lista de permitidos: una cuenta del panel que no es Admin solo llega a las rutas de esta
 * tabla para las que tiene alguno de los permisos listados, más su propia cuenta (SELF_ROUTES; la
 * acción revisa que sea la suya). Todo lo demás es 403, así una ruta nueva nunca queda abierta por
 * olvidarse de un guard: queda solo para Admin hasta que se la sume acá.
 *
 * Lo aplica el jwtValidator a cada request con token del panel, y otra vez los guards de las rutas
 * (requirePanelAccess). Se compara contra la URL original sin query, distinguiendo mayúsculas: una
 * variante rara de la ruta (que Express igual enrutaría) queda afuera, que es el lado seguro.
 * El prefijo /api/v1 es opcional al comparar (los tests montan los routers sin él); fuera de
 * /api/v1 solo hay páginas públicas (/u/, /connect/, /raffle/, /invite/…) que no chocan con la tabla.
 */

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type RoutePermission = { methods: readonly Method[]; pattern: string; re: RegExp; perms: readonly string[] };

const ALL: readonly Method[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PREFIX = "/api/v1";
/** Un segmento de ruta no vacío que no es "." ni ".." (por si algo delante no normaliza la URL). */
const SEG = "(?!\\.\\.?(?:\\/|$))[^/]+";

/**
 * "/gestion/staff/:id" → /^\/api\/v1\/gestion\/staff\/[^/]+\/?$/. ":n" = solo dígitos.
 * Un "/*" al final = cualquier cantidad de segmentos no vacíos debajo.
 */
const toRegExp = (pattern: string): RegExp => {
  const deep = pattern.endsWith("/*");
  const body = (deep ? pattern.slice(0, -2) : pattern)
    .split("/")
    .map((seg) => {
      if (seg === ":n") return "\\d+";
      if (seg.startsWith(":")) return SEG;
      return seg.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
    })
    .join("\\/");
  return new RegExp(`^(?:${PREFIX.replace(/\//g, "\\/")})?${body}${deep ? `(?:\\/${SEG})*` : ""}\\/?$`);
};

const rules: RoutePermission[] = [];
const allow = (methods: readonly Method[] | Method, pattern: string, perms: readonly string[] | string) => {
  rules.push({
    methods: typeof methods === "string" ? [methods] : methods,
    pattern,
    re: toRegExp(pattern),
    perms: typeof perms === "string" ? [perms] : perms,
  });
};

/* ---------- General ---------- */
allow("GET", "/admin/dashboard/stats", ["dashboard", "suscripcion"]);
allow("GET", "/admin/dashboard/metrics", "metricas");
// Sincronización con Mercado Pago (botón del Dashboard y de Usuarios).
allow("GET", "/cron/mercadopago-sync/status", ["dashboard", "usuarios"]);
allow("POST", "/cron/mercadopago-sync", ["dashboard", "usuarios"]);

/* ---------- Miembros ---------- */
allow("GET", "/users", ["usuarios", "notificaciones"]);
allow("GET", "/users/:n", ["usuarios", "alta-miembro"]);
allow("DELETE", "/users/:n", "usuarios");
allow("PATCH", "/admin/users/:n", "usuarios");
allow("POST", "/admin/users/:n/mercadopago-reconcile", "usuarios");
allow("POST", "/admin/members/provision", "usuarios");
allow("GET", "/admin/members/by-app-user/:id", ["usuarios", "alta-miembro"]);
allow("PATCH", "/admin/members/by-app-user/:id/forum", "usuarios");
allow("PATCH", "/admin/members/by-app-user/:id/mercadopago", ["usuarios", "alta-miembro"]);
allow("POST", "/admin/members/by-app-user/:id/link-subscription", "alta-miembro");
allow(["GET", "POST", "DELETE"], "/admin/members/by-app-user/:id/forum-link", "alta-miembro");
allow("GET", "/admin/members/forum-members/:id", "alta-miembro");
allow("GET", "/admin/users/birthdays", "cumpleanos");

/* ---------- Comunicación ---------- */
allow("GET", "/admin/whatsapp-bot/stats", "whatsapp-bot");
allow(["GET", "POST"], "/notifications", "notificaciones");
allow(["GET", "PATCH", "DELETE"], "/notifications/:id", "notificaciones");
allow(["GET", "POST"], "/email-campaigns", "mails");
allow(["GET"], "/email-campaigns/config", "mails");
allow(["GET"], "/email-campaigns/audiences", "mails");
allow(["POST"], "/email-campaigns/preview", "mails");
allow(["GET", "PATCH", "DELETE"], "/email-campaigns/:id", "mails");
allow(["GET"], "/email-campaigns/:id/preview", "mails");
allow(["GET"], "/email-campaigns/:id/audience-count", "mails");
allow(["POST"], "/email-campaigns/:id/:accion", "mails");

/* ---------- Comunidad: moderación del feed ---------- */
allow("GET", "/feed/admin/reports/summary", "feed");
allow("GET", "/feed/admin/reports", "feed");
allow("POST", "/feed/admin/reports/dismiss-target", "feed");
allow("POST", "/feed/admin/reports/:id/dismiss", "feed");
allow("GET", "/feed/admin/posts", "feed");
allow("PATCH", "/feed/admin/posts/:id", "feed");
allow("PATCH", "/feed/admin/comments/:id", "feed");
allow(["POST", "DELETE"], "/feed/admin/posts/:id/global-pin", "feed");
allow("POST", "/feed/admin/posts/:id/:accion", "feed");
allow("POST", "/feed/admin/comments/:id/:accion", "feed");
allow(["GET", "POST"], "/feed/admin/bans", "feed");
allow("POST", "/feed/admin/bans/:id/lift", "feed");
allow(["GET", "POST"], "/feed/admin/moderators", "feed");
allow("DELETE", "/feed/admin/moderators/:id", "feed");
allow("GET", "/feed/admin/moderation-log", "feed");

/* ---------- Beneficios ---------- */
allow("POST", "/commerces", "comercios");
allow(["PATCH", "DELETE"], "/commerces/:id", "comercios");
allow("POST", "/categories", "categorias");
allow(["PATCH", "DELETE"], "/categories/:id", "categorias");

/* ---------- Actividades ---------- */
allow(["GET", "POST"], "/admin/raffles", "sorteos");
allow(["GET", "PATCH", "DELETE"], "/admin/raffles/:id", "sorteos");
allow(["GET", "POST", "PATCH"], "/admin/raffles/:id/:accion", "sorteos");
allow(["GET", "POST"], "/admin/bingo-events", "bingo");
allow(["GET", "PATCH", "DELETE"], "/admin/bingo-events/:id", "bingo");
allow(["GET", "POST"], "/admin/bingo-events/:id/:accion", "bingo");
allow(["PATCH", "DELETE"], "/admin/bingo-events/:id/stands/:standId", "bingo");

/* ---------- Eventos ---------- */
allow(["GET", "POST"], "/admin/events", "eventos");
allow(["GET", "PATCH", "DELETE"], "/admin/events/:id", "eventos");
allow(["GET", "POST"], "/gestion/eventos", "eventos-gestion");
allow("GET", "/gestion/eventos/opciones", "eventos-gestion");
allow(["GET", "PATCH", "DELETE"], "/gestion/eventos/:id", "eventos-gestion");
// Underc0de Day: todo el backoffice (borrar una edición, además, pide Admin en la ruta).
allow(ALL, "/ucday/*", "ucday");

/* ---------- Gestión interna ---------- */
allow("GET", "/gestion/dashboard", "gestion-dashboard");
allow("GET", "/gestion/calendario", "gestion-calendario");
const gestionCrud = (recurso: string, perm: string, lectores: readonly string[] = []) => {
  allow(["GET", "POST"], `/gestion/${recurso}`, [perm, ...lectores]);
  allow(["GET", "PATCH", "DELETE"], `/gestion/${recurso}/:n`, perm);
};
// Staff y áreas se leen también desde la otra página (selectores) y desde Merchandising.
gestionCrud("staff", "gestion-staff", ["gestion-areas", "gestion-merchandising"]);
// Vínculo staff ↔ cuenta de la app: solo la página de staff (datos personales).
allow("GET", "/gestion/staff/buscar-miembros", "gestion-staff");
allow("PUT", "/gestion/staff/:n/miembro", "gestion-staff");
allow("PUT", "/gestion/usuarios/:n/staff", "gestion-staff");
gestionCrud("areas", "gestion-areas", ["gestion-staff"]);
gestionCrud("empresas", "gestion-empresas");
gestionCrud("tipos-donacion", "gestion-tipos-donacion");
gestionCrud("pasantes", "gestion-pasantes");
gestionCrud("institutos", "gestion-institutos");
gestionCrud("pasantias", "gestion-pasantias");
gestionCrud("proveedores", "gestion-proveedores");
gestionCrud("speakers", "gestion-speakers");
gestionCrud("merchandising", "gestion-merchandising");
gestionCrud("publicaciones", "gestion-publicaciones");
for (const r of ["institutos", "tipos-donacion", "proveedores", "speakers", "merchandising"]) {
  allow("GET", `/gestion/${r}/sugerencias`, `gestion-${r}`);
}
allow("GET", "/gestion/opciones", ["gestion-empresas", "gestion-pasantes", "gestion-pasantias"]);
allow("GET", "/gestion/archivos/logo/:n/enlace", "gestion-empresas");
allow("GET", "/gestion/archivos/contrato/:n/enlace", "gestion-empresas");
allow("GET", "/gestion/archivos/cv/:n/enlace", "gestion-pasantes");
allow("GET", "/gestion/archivos/flyer/:n/enlace", "gestion-publicaciones");

/* ---------- Intelligence: una sección por página ---------- */
for (const page of INTEL_PAGES) {
  const seccion = page.slice("intel-".length);
  allow("GET", `/gestion/intel/s/${seccion}`, page);
  allow("POST", `/gestion/intel/s/${seccion}/:accion`, page);
}
// El Plan del mes lanza el agente "informe-mejora" (la acción revisa la tarea pedida).
allow("POST", "/gestion/intel/s/agentes/agente_ejecutar", ["intel-agentes", "intel-plan"]);
// Comunes a todas las páginas de Intelligence.
allow("GET", "/gestion/intel/vivo", INTEL_PAGES);
allow("POST", "/gestion/intel/cache/vaciar", INTEL_PAGES);
allow("POST", "/gestion/intel/puente/probar", INTEL_PAGES);
allow("POST", "/gestion/intel/exportacion", INTEL_PAGES);

/* ---------- Configuración ---------- */
allow(["GET", "PATCH"], "/environments/MERCADO_PAGO_PRICE", "suscripcion");
allow(["GET", "POST"], "/admin-users", "admins");
allow("GET", "/admin-users/permisos", "admins");
allow("DELETE", "/admin-users/:n", "admins");

export const ROUTE_PERMISSIONS: readonly RoutePermission[] = rules;

/**
 * Lo propio de cada cuenta, para cualquier cuenta del panel (la acción revisa a quién toca):
 *  - su cuenta (ver y editar nombre/contraseña);
 *  - sus tokens del MCP ("Mi perfil"): solo los suyos, y actúan con sus mismos permisos.
 */
const SELF_ROUTES: readonly { methods: readonly Method[]; re: RegExp }[] = [
  { methods: ["GET", "PATCH"], re: toRegExp("/admin-users/:n") },
  { methods: ["GET", "POST"], re: toRegExp("/gestion/intel/mis-tokens") },
  { methods: ["DELETE"], re: toRegExp("/gestion/intel/mis-tokens/:n") },
];

export const requestPathOf = (req: Request): string => {
  const raw = (req as any).originalUrl ?? `${(req as any).baseUrl ?? ""}${(req as any).path ?? ""}`;
  return String(raw ?? "").split("?")[0];
};

/**
 * Permisos que abren la ruta (alguno alcanza), "self" si es la cuenta propia, o null si la ruta no
 * está en la tabla (solo Admin).
 */
export const permissionsForRoute = (method: string, path: string): readonly string[] | "self" | null => {
  const m = String(method || "").toUpperCase();
  const found = new Set<string>();
  let matched = false;
  for (const r of rules) {
    if (r.methods.includes(m as Method) && r.re.test(path)) {
      matched = true;
      r.perms.forEach((p) => found.add(p));
    }
  }
  if (matched) return [...found];
  // HEAD se trata como GET (Express lo enruta igual).
  if (m === "HEAD") return permissionsForRoute("GET", path);
  if (SELF_ROUTES.some((r) => r.methods.includes(m as Method) && r.re.test(path))) return "self";
  return null;
};

/** Lo que el jwtValidator deja en req.auth para una cuenta del panel. */
export type PanelAuth = { isDashboardUser?: boolean; role?: unknown; permisos?: readonly string[] };

export const isSuperAdmin = (auth: PanelAuth | undefined | null): boolean =>
  !!auth && auth.isDashboardUser === true && auth.role === "admin";

/**
 * Permisos de la cuenta del request. Los pone el jwtValidator (leídos de la base en cada request).
 * Si faltan (dobles de prueba que solo traen el rol), la plantilla de ese rol.
 */
export const permissionsOf = (auth: PanelAuth | undefined | null): readonly string[] => {
  if (!auth || auth.isDashboardUser !== true) return [];
  if (Array.isArray(auth.permisos)) return auth.permisos;
  const preset = Object.keys(PRESETS).find((p) => p.toLowerCase() === String(auth.role ?? "").toLowerCase());
  return preset && isPresetName(preset) ? PRESETS[preset] : [];
};

export const hasPermission = (auth: PanelAuth | undefined | null, perm: string): boolean =>
  isSuperAdmin(auth) || permissionsOf(auth).includes(perm);

/** ¿Esta cuenta del panel puede usar esta ruta? Admin: siempre. Resto: tabla de permisos o su cuenta. */
export const panelMayAccess = (auth: PanelAuth | undefined | null, method: string, path: string): boolean => {
  if (!auth || auth.isDashboardUser !== true) return false;
  if (isSuperAdmin(auth)) return true;
  const need = permissionsForRoute(method, path);
  if (need === null) return false;
  if (need === "self") return true;
  const mine = permissionsOf(auth);
  return need.some((p) => mine.includes(p));
};

export { GESTION_PAGES };
