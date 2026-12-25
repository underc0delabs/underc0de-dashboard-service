import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import express from "express";
import {
  INTEL_PAGES,
  PERMISSION_KEYS,
  PRESETS,
  effectivePermissions,
} from "../modules/adminUsers/core/domain/permissions.js";
import { ROUTE_PERMISSIONS, panelMayAccess, permissionsForRoute } from "./panelRoutePermissions.js";

/**
 * 1. Toda ruta del panel (con guard de panel o bajo /admin, /gestion, /ucday, /admin-users…) tiene
 *    permiso asignado en panelRoutePermissions.ts o figura acá como "solo Admin" (ADMIN_ONLY).
 *    Una ruta nueva sin decisión hace fallar el test.
 * 2. Matriz antes/después: con cada rol de antes (y accesoUcday), lo que alcanza con su plantilla
 *    de permisos es exactamente lo que alcanzaba con el rol, salvo la lista EXPECTED_LOSSES (rutas
 *    que el rol alcanzaba por la API sin tener la sección en su menú). Nadie gana nada.
 *
 * La foto de "antes" (panelRoutePermissions.legacy.json) son las rutas y guards de main antes del
 * cambio (2026-12-25), sacadas del router armado igual que abajo.
 */

const require = createRequire(import.meta.url);
const LEGACY: Array<[string, string, string[]]> = require("./panelRoutePermissions.legacy.json");

/** Arma la app con todas las rutas (sin base de datos ni servidor) y lista método, ruta y guards. */
const buildRoutes = async (): Promise<Array<[string, string, string[]]>> => {
  await import("../polyfills.js");
  const { DependencyManager } = await import("../dependencyManager.js");
  const { default: MiddlewaresInitializer } = await import("./MidlewaresInitalizer.js");
  const { default: ModulesInitializer } = await import("../modules/ModulesInitializer.js");
  const { default: ReduceRouters } = await import("../server/RoutesReducer.js");
  const { default: ServicesInitializer } = await import("../services/ServicesInitalizer.js");
  await import("../modules/modelsRelations.js");
  const dm = new DependencyManager();
  const app = express();
  const use = (app as any).use.bind(app);
  (app as any).use = (...a: any[]) => {
    if (typeof a[0] === "string") for (const h of a.slice(1)) (h as any).__prefix = a[0];
    return use(...a);
  };
  ServicesInitializer(dm);
  ModulesInitializer(dm);
  MiddlewaresInitializer(dm);
  ReduceRouters(app as any, dm);
  const out: Array<[string, string, string[]]> = [];
  const walk = (stack: any[], prefix: string) => {
    for (const l of stack) {
      if (l.route) {
        const names = l.route.stack.map((s: any) => s.name || "<anonymous>");
        for (const m of Object.keys(l.route.methods)) if (m !== "_all") out.push([m.toUpperCase(), `${prefix}${l.route.path}`, names]);
      } else if (l.handle?.stack) {
        walk(l.handle.stack, prefix + String(l.handle.__prefix ?? "").replace(/\/$/, ""));
      }
    }
  };
  walk(((app as any)._router ?? (app as any).router).stack, "");
  return out;
};

const PANEL_GUARDS = new Set([
  "requireAdmin",
  "requireDashboardUser",
  "requirePanelAccess",
  "requireAdminRole",
  "requireAdminRoleOrSelf",
  "requireUcday",
  "requireUcdayAdmin",
]);
const PANEL_PREFIX = /^\/api\/v1\/(admin\/|admin-users|gestion\/|ucday\/|email-campaigns|notifications|cron\/|payments|subscription-plans|environments)/;

/** Rutas del panel que quedan solo para Admin (sin permiso asignado), a propósito. */
const ADMIN_ONLY = new Set([
  "POST /api/v1/admin/notifications/send",
  "GET /api/v1/admin/notifications",
  "POST /api/v1/payments",
  "GET /api/v1/payments",
  "GET /api/v1/payments/:id",
  "PATCH /api/v1/payments/:id",
  "DELETE /api/v1/payments/:id",
  "GET /api/v1/subscription-plans",
  "GET /api/v1/subscription-plans/sync-mercadopago",
  "POST /api/v1/admin-users/users-metrics",
  "GET /api/v1/users/metrics",
  "DELETE /api/v1/ucday/ediciones/:ed", // además requireUcdayAdmin
  "GET /api/v1/cron/mercadopago-debug",
  "POST /api/v1/cron/gamification-badges",
  "POST /api/v1/cron/apple-expiry",
  "POST /api/v1/cron/raffles-sync",
  "POST /api/v1/cron/notifications-scan",
  "GET /api/v1/cron/forum/followed-topic-replies",
]);

/** Rutas de /cron que también aceptan el token del panel (requireCronOrAdmin, sin nombre en la cadena). */
const CRON_OR_ADMIN = new Set([
  "GET /api/v1/cron/mercadopago-debug",
  "GET /api/v1/cron/mercadopago-sync/status",
  "POST /api/v1/cron/mercadopago-sync",
  "POST /api/v1/cron/gamification-badges",
  "POST /api/v1/cron/apple-expiry",
  "POST /api/v1/cron/raffles-sync",
  "POST /api/v1/cron/notifications-scan",
  "GET /api/v1/cron/forum/followed-topic-replies",
]);

const SECTIONS = INTEL_PAGES.map((p) => p.slice("intel-".length));
/** Rutas concretas de ejemplo para un patrón de Express. */
const samples = (path: string): string[] => {
  let list = [path];
  const sub = (name: string, values: string[]) => {
    list = list.flatMap((p) => (p.includes(`:${name}`) ? values.map((v) => p.replace(`:${name}`, v)) : [p]));
  };
  sub("seccion", SECTIONS);
  sub("tipo", ["logo", "contrato", "cv", "flyer"]);
  sub("entidad", ["empresas"]);
  sub("key", ["MERCADO_PAGO_PRICE", "OTRA"]);
  return list.map((p) => p.replace(/:[A-Za-z_]+/g, "5"));
};

/**
 * Ruta que alcanza un token del panel con un guard de panel, o bajo un prefijo del panel con
 * jwtValidator (sin ser solo de la app), o /cron con requireCronOrAdmin. Las públicas, los enlaces
 * firmados, el login y las de token propio no cuentan.
 */
const isPanelRoute = (m: string, path: string, guards: string[]) =>
  guards.some((g) => PANEL_GUARDS.has(g)) ||
  CRON_OR_ADMIN.has(`${m} ${path}`) ||
  (PANEL_PREFIX.test(path) && guards.includes("jwtValidator") && !guards.includes("requireAppUser"));

test("cada permiso de una ruta existe; toda ruta del panel tiene permiso o es solo de Admin a propósito", async () => {
  for (const r of ROUTE_PERMISSIONS) for (const p of r.perms) assert.ok(PERMISSION_KEYS.includes(p), `${r.pattern}: ${p}`);
  const routes = await buildRoutes();
  assert.ok(routes.length > 300, "se armaron las rutas");
  const missing: string[] = [];
  const stale: string[] = [];
  for (const [m, path, guards] of routes) {
    if (!isPanelRoute(m, path, guards)) continue;
    const key = `${m} ${path}`;
    const mapped = samples(path).some((p) => permissionsForRoute(m, p) !== null);
    if (ADMIN_ONLY.has(key)) {
      if (mapped && key !== "DELETE /api/v1/ucday/ediciones/:ed") stale.push(key);
      continue;
    }
    if (!mapped) missing.push(key);
  }
  assert.deepEqual(missing, [], "rutas del panel sin permiso (sumalas a panelRoutePermissions.ts o a ADMIN_ONLY)");
  assert.deepEqual(stale, [], "rutas en ADMIN_ONLY que ya tienen permiso");
  const keys = new Set(routes.map(([m, p]) => `${m} ${p}`));
  for (const k of ADMIN_ONLY) assert.ok(keys.has(k), `ADMIN_ONLY tiene una ruta que no existe: ${k}`);
});

/* ---------- Matriz antes/después ---------- */

type Who = { rol: "Editor" | "GestionAdmin" | "Gestion" | "UcDay"; acceso: boolean };
const WHO: Who[] = [
  { rol: "Editor", acceso: false },
  { rol: "Editor", acceso: true },
  { rol: "GestionAdmin", acceso: false },
  { rol: "GestionAdmin", acceso: true },
  { rol: "Gestion", acceso: false },
  { rol: "Gestion", acceso: true },
  { rol: "UcDay", acceso: false },
];

/** Reglas de antes (jwtValidator + gestionConfinement + guards por rol), para un rol que no es Admin. */
const legacyAllows = (who: Who, m: string, path: string, guards: string[]): boolean => {
  const role = who.rol.toLowerCase();
  const gestionRole = role === "gestion" || role === "gestionadmin";
  const isUcdayPath = /^\/api\/v1\/ucday(\/|$)/.test(path);
  if (gestionRole) {
    const ok = [/^\/api\/v1\/gestion(\/|$)/, /^\/api\/v1\/admin-users\/?$/, /^\/api\/v1\/admin-users\/\d+\/?$/].some((re) => re.test(path));
    if (!ok && !(who.acceso && isUcdayPath)) return false;
  }
  if (role === "ucday" && !isUcdayPath && !/^\/api\/v1\/admin-users\/\d+\/?$/.test(path)) return false;
  const confined = gestionRole || role === "ucday";
  const g = guards.slice(guards.indexOf("jwtValidator") + 1);
  if (g.includes("requireAdminRole") || g.includes("requireUcdayAdmin")) return false;
  if (g.includes("requireUcday")) return role === "ucday" || who.acceso;
  if (g.includes("requireAdmin") || g.includes("requireDashboardUser")) return !confined;
  if (path.startsWith("/api/v1/cron/")) return !confined; // requireCronOrAdmin → requireAdmin
  if (path.startsWith("/api/v1/gestion/intel/")) return role === "gestionadmin";
  if (path.startsWith("/api/v1/gestion/")) return gestionRole;
  if (/^\/api\/v1\/admin-users(\/\d+)?\/?$/.test(path)) {
    const self = /\/\d+\/?$/.test(path) && (m === "GET" || m === "PATCH");
    return self || role === "gestionadmin";
  }
  return !confined;
};

/** Reglas de ahora: la tabla de permisos (jwtValidator y guards) y los guards que siguen pidiendo Admin. */
const newAllows = (who: Who, m: string, path: string, guards: string[]): boolean => {
  if (guards.includes("requireAdminRole") || guards.includes("requireUcdayAdmin")) return false;
  const permisos = effectivePermissions({ rol: who.rol, accesoUcday: who.acceso });
  return panelMayAccess({ isDashboardUser: true, role: who.rol.toLowerCase(), permisos }, m, path);
};

/**
 * Lo que cada rol alcanzaba por la API sin tener la sección en su menú (secciones que eran de
 * Admin, o tareas de cron). Ahora es de quien tenga ese permiso (o solo de Admin).
 */
const EDITOR_LOSSES = [
  "GET /api/v1/admin/dashboard/metrics", // Métricas (era de Admin en el menú)
  "GET /api/v1/admin/notifications",
  "GET /api/v1/notifications", // Notificaciones push (Admin)
  "GET /api/v1/notifications/5",
  "GET /api/v1/users/metrics",
  "POST /api/v1/admin-users/users-metrics",
  "POST /api/v1/admin/members/by-app-user/5/link-subscription", // Alta miembro (Admin)
  "GET /api/v1/subscription-plans",
  "GET /api/v1/subscription-plans/sync-mercadopago",
  "GET /api/v1/cron/mercadopago-debug",
  "POST /api/v1/cron/gamification-badges",
  "POST /api/v1/cron/apple-expiry",
  "POST /api/v1/cron/raffles-sync",
  "POST /api/v1/cron/notifications-scan",
  "GET /api/v1/cron/forum/followed-topic-replies",
  "GET /api/v1/environments/MERCADO_PAGO_PRICE", // Valor suscripción (Admin)
  "GET /api/v1/environments/OTRA",
];
const isEditorLoss = (key: string) => EDITOR_LOSSES.includes(key) || /^\w+ \/api\/v1\/feed\/admin\//.test(key); // Feed (Admin)

test("matriz antes/después: cada rol de antes conserva exactamente su acceso con su plantilla", async () => {
  const routes = await buildRoutes();
  const current = new Map(routes.map(([m, p, g]) => [`${m} ${p}`, g]));
  const gains: string[] = [];
  const losses: string[] = [];
  let checked = 0;
  for (const [m, path, oldGuards] of LEGACY) {
    if (!isPanelRoute(m, path, oldGuards)) continue;
    const newGuards = current.get(`${m} ${path}`);
    assert.ok(newGuards, `la ruta ${m} ${path} desapareció`);
    for (const p of samples(path)) {
      for (const who of WHO) {
        const before = legacyAllows(who, m, p, oldGuards);
        const after = newAllows(who, m, p, newGuards!);
        checked++;
        const key = `${m} ${p}`;
        if (after && !before) gains.push(`${who.rol}${who.acceso ? "+ucday" : ""} ${key}`);
        if (before && !after && !(who.rol === "Editor" && isEditorLoss(key))) {
          losses.push(`${who.rol}${who.acceso ? "+ucday" : ""} ${key}`);
        }
      }
    }
  }
  assert.ok(checked > 1000);
  assert.deepEqual(gains, [], "nadie gana acceso");
  assert.deepEqual(losses, [], "nadie pierde acceso (fuera de EDITOR_LOSSES)");
});

test("las secciones que el Editor veía en el menú siguen andando con la plantilla Editor", () => {
  const editor = { isDashboardUser: true, role: "editor", permisos: [...PRESETS.Editor] };
  for (const [m, p] of [
    ["GET", "/api/v1/admin/dashboard/stats"],
    ["GET", "/api/v1/users"],
    ["PATCH", "/api/v1/admin/users/5"],
    ["POST", "/api/v1/admin/members/provision"],
    ["GET", "/api/v1/admin/users/birthdays"],
    ["GET", "/api/v1/admin/whatsapp-bot/stats"],
    ["POST", "/api/v1/commerces"],
    ["DELETE", "/api/v1/categories/5"],
    ["POST", "/api/v1/admin/raffles/5/draw"],
    ["PATCH", "/api/v1/admin/bingo-events/5/stands/9"],
    ["POST", "/api/v1/admin/events"],
    ["POST", "/api/v1/cron/mercadopago-sync"],
  ]) {
    assert.equal(panelMayAccess(editor, m, p), true, `${m} ${p}`);
  }
});

test("Intelligence: un permiso por página; las rutas comunes con cualquiera de ellas", () => {
  const solo = (perm: string) => ({ isDashboardUser: true, role: "editor", permisos: [perm] });
  assert.equal(panelMayAccess(solo("intel-seo"), "GET", "/api/v1/gestion/intel/s/seo"), true);
  assert.equal(panelMayAccess(solo("intel-seo"), "GET", "/api/v1/gestion/intel/s/configuracion"), false);
  assert.equal(panelMayAccess(solo("intel-seo"), "POST", "/api/v1/gestion/intel/s/configuracion/crear_token"), false);
  assert.equal(panelMayAccess(solo("intel-seo"), "GET", "/api/v1/gestion/intel/vivo"), true);
  assert.equal(panelMayAccess(solo("intel-plan"), "POST", "/api/v1/gestion/intel/s/agentes/agente_ejecutar"), true);
  assert.equal(panelMayAccess(solo("intel-plan"), "POST", "/api/v1/gestion/intel/s/agentes/agente_cancelar"), false);
  assert.equal(panelMayAccess(solo("intel-plan"), "GET", "/api/v1/gestion/intel/s/agentes"), false);
  assert.equal(panelMayAccess(solo("gestion-staff"), "GET", "/api/v1/gestion/intel/vivo"), false);
  // Tokens MCP propios ("Mi perfil"): cualquier cuenta; la acción filtra por la cuenta del JWT.
  for (const perm of ["gestion-staff", "ucday", "usuarios"]) {
    assert.equal(panelMayAccess(solo(perm), "GET", "/api/v1/gestion/intel/mis-tokens"), true);
    assert.equal(panelMayAccess(solo(perm), "POST", "/api/v1/gestion/intel/mis-tokens"), true);
    assert.equal(panelMayAccess(solo(perm), "DELETE", "/api/v1/gestion/intel/mis-tokens/5"), true);
    assert.equal(panelMayAccess(solo(perm), "PATCH", "/api/v1/gestion/intel/mis-tokens/5"), false);
    assert.equal(panelMayAccess(solo(perm), "DELETE", "/api/v1/gestion/intel/mis-tokens/abc"), false);
    assert.equal(panelMayAccess(solo(perm), "POST", "/api/v1/gestion/intel/s/configuracion/revocar_token"), false);
  }
});

test("rutas raras: mayúsculas, segmentos vacíos o con puntos y métodos inventados no abren nada", () => {
  const all = { isDashboardUser: true, role: "editor", permisos: [...PERMISSION_KEYS] };
  for (const [m, p] of [
    ["GET", "/api/v1/UCDAY/ediciones"],
    ["GET", "/api/v1/ucday/../admin-users"],
    ["GET", "/api/v1/ucday/./x"],
    ["GET", "/api/v1/gestion/staff/5/../../../payments"],
    ["GET", "/api/v1//gestion/staff"],
    ["GET", "/api/v1/payments"],
    ["TRACE", "/api/v1/ucday/ediciones"],
    ["GET", "/api/v1/environments/OTRA"],
    ["PATCH", "/api/v1/environments/OTRA"],
    ["GET", "/api/v1/users/me"],
  ]) {
    assert.equal(panelMayAccess(all, m, p), false, `${m} ${p}`);
  }
  assert.equal(panelMayAccess({ isDashboardUser: false, role: "admin" }, "GET", "/api/v1/users"), false, "token de la app");
  assert.equal(panelMayAccess({ isDashboardUser: true, role: "admin" }, "GET", "/api/v1/payments"), true);
});
