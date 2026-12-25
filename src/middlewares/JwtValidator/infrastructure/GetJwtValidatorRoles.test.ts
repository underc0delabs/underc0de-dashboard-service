import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import jwt from "jsonwebtoken";

// La configuración se lee al importar: definirla antes de cargar el validador.
process.env.SECRETPRIVATEKEY = "test-dashboard-secret";
process.env.FORUM_JWT_SECRET = "test-forum-secret";

const { default: getJwtValidator } = await import("./GetJwtValidator.js");
const { passwordFingerprint } = await import("../../../modules/adminUsers/core/domain/passwordFingerprint.js");
const { requireAdmin } = await import("../../RequireAdmin.js");
const { requireDashboardUser } = await import("../../RequireDashboardUser.js");
const { requireAdminRole } = await import("../../RequireAdminRole.js");
const { requirePanelAccess } = await import("../../RequirePanelAccess.js");

(axios as any).get = async () => ({ status: 401, data: {} });

const SECRET = "test-dashboard-secret";
const HASH = "$2b$10$abcdefghijklmnopqrstuuJ9eXm1Xq1Z0bq3a5Jt2b0Vf7a0bC1dO";
const ADMINS: Record<string, any> = {
  "1": { id: 1, status: true, rol: "Admin", password: HASH },
  "2": { id: 2, status: true, rol: "Editor", password: HASH },
  "3": { id: 3, status: true, rol: "GestionAdmin", password: HASH },
  "4": { id: 4, status: true, rol: "Gestion", password: HASH },
  "5": { id: 5, status: false, rol: "Gestion", password: HASH },
  "6": { id: 6, status: true, rol: "Desconocido", password: HASH },
  "7": { id: 7, status: true, rol: "UcDay", password: HASH },
  "8": { id: 8, status: true, rol: "Gestion", password: HASH, accesoUcday: true },
  "9": { id: 9, status: true, rol: "Editor", password: HASH, accesoUcday: true },
  // Cuenta con permisos propios (lista guardada): solo Comercios y el Tablero de gestión.
  "10": { id: 10, status: true, rol: "Editor", password: HASH, permisos: "comercios,gestion-dashboard" },
  // Lista con una clave inventada: se ignora (nunca da acceso).
  "11": { id: 11, status: true, rol: "Editor", password: HASH, permisos: "todo,admin,*" },
  // Lista vacía explícita: nada (aunque el rol de origen sea Editor).
  "12": { id: 12, status: true, rol: "Editor", password: HASH, permisos: "" },
};
const adminUserRepository: any = {
  getById: async (id: string) => {
    const r = ADMINS[id];
    if (!r) return null;
    const { password, ...rest } = r;
    return rest;
  },
  getOne: async (q: any, includePassword = false) => {
    const r = ADMINS[String(q.id)];
    if (!r) return null;
    if (includePassword) return { ...r };
    const { password, ...rest } = r;
    return rest;
  },
};
const userRepository: any = { getById: async () => null };
const resolver: any = { resolve: async () => ({ userId: null }) };
const validator = getJwtValidator(adminUserRepository, userRepository, undefined, resolver);

const token = (id: string, extra: Record<string, unknown> = {}) =>
  jwt.sign({ id, typ: "admin", ...extra }, SECRET, { expiresIn: 900 });

const run = async (tok: string, originalUrl: string, method = "GET") => {
  const req: any = {
    header: (n: string) => (n.toLowerCase() === "authorization" ? `Bearer ${tok}` : undefined),
    method,
    path: originalUrl.replace(/^\/api\/v1/, ""),
    originalUrl,
  };
  let status = 200;
  let body: any = null;
  let nextCalled = false;
  const res: any = {
    status(code: number) {
      status = code;
      return res;
    },
    json(b: any) {
      body = b;
      return res;
    },
  };
  await validator(req, res, () => {
    nextCalled = true;
  });
  return { status: nextCalled ? 200 : status, body, auth: req.auth, req, nextCalled };
};

/** Rutas de la app (muestra de cada módulo) que una cuenta sin esos permisos nunca debe alcanzar. */
const APP_PATHS = [
  "/api/v1/users",
  "/api/v1/users/5",
  "/api/v1/admin/members/provision",
  "/api/v1/notifications",
  "/api/v1/push-notifications",
  "/api/v1/admin/dashboard/stats",
  "/api/v1/feed/admin/reports/summary",
  "/api/v1/commerces",
  "/api/v1/categories",
  "/api/v1/admin/raffles",
  "/api/v1/events",
  "/api/v1/bingo/admin/events",
  "/api/v1/subscription-plans",
  "/api/v1/email-campaigns",
  "/api/v1/cron/mercadopago-sync/status",
  "/api/v1/admin-users/users-metrics",
  "/api/v1/environments",
  "/api/v1/payments",
  "/api/v1/users/me",
  "/api/v1/feed",
];

const denied = async (id: string, p: string, method = "GET") => {
  const r = await run(token(id), p, method);
  assert.equal(r.nextCalled, false, `${id} ${method} ${p}`);
  assert.equal(r.status, 403, `${id} ${method} ${p}`);
  assert.equal(r.body.code, "UC-AUTH-007");
};
const allowed = async (id: string, p: string, method = "GET") => {
  const r = await run(token(id), p, method);
  assert.equal(r.status, 200, `${id} ${method} ${p}`);
  return r;
};

test("Gestion y GestionAdmin: 403 UC-AUTH-007 en cualquier ruta de la app, sin llegar al handler", async () => {
  for (const id of ["3", "4"]) for (const p of APP_PATHS) await denied(id, p);
});

test("Gestion y GestionAdmin pasan a /gestion y a su cuenta; GestionAdmin también a /admin-users e Intelligence", async () => {
  for (const id of ["3", "4"]) {
    for (const p of ["/api/v1/gestion/staff", "/api/v1/gestion/areas/2", `/api/v1/admin-users/${id}`, "/api/v1/gestion/eventos"]) {
      const r = await allowed(id, p);
      assert.equal(r.auth.isDashboardUser, true);
      assert.ok(Array.isArray(r.auth.permisos));
    }
  }
  await allowed("3", "/api/v1/admin-users");
  await allowed("3", "/api/v1/gestion/intel/s/resumen");
  await denied("4", "/api/v1/admin-users");
  await denied("4", "/api/v1/gestion/intel/s/resumen");
  assert.equal((await run(token("3"), "/api/v1/gestion/staff")).auth.role, "gestionadmin");
  assert.equal((await run(token("4"), "/api/v1/gestion/staff")).auth.role, "gestion");
});

test("Admin pasa a todo (sin lista de permisos); Editor a sus secciones de la app y nada más", async () => {
  for (const p of [...APP_PATHS, "/api/v1/gestion/staff", "/api/v1/ucday/ediciones", "/api/v1/gestion/intel/s/plan"]) {
    const a = await allowed("1", p);
    assert.deepEqual([a.auth.isAdmin, a.auth.role, a.auth.permisos], [true, "admin", undefined]);
  }
  const e = await allowed("2", "/api/v1/users");
  assert.deepEqual([e.auth.isAdmin, e.auth.role], [true, "editor"]);
  await allowed("2", "/api/v1/admin/raffles");
  await allowed("2", "/api/v1/commerces", "POST");
  for (const p of ["/api/v1/gestion/staff", "/api/v1/ucday/ediciones", "/api/v1/feed/admin/reports", "/api/v1/email-campaigns", "/api/v1/admin-users", "/api/v1/payments"]) {
    await denied("2", p);
  }
});

test("cuenta desactivada o rol desconocido: 401", async () => {
  assert.equal((await run(token("5"), "/api/v1/gestion/staff")).status, 401);
  assert.equal((await run(token("6"), "/api/v1/users")).status, 401, "un rol desconocido no entra");
});

test("huella de contraseña: si la contraseña cambió el token deja de valer; sin huella (tokens viejos) sigue", async () => {
  const good = passwordFingerprint(HASH, SECRET);
  assert.equal((await run(token("1", { pwv: good }), "/api/v1/users")).status, 200);
  assert.equal((await run(token("1", { pwv: "0".repeat(good.length) }), "/api/v1/users")).status, 401);
  assert.equal((await run(token("1", { pwv: 123 }), "/api/v1/users")).status, 401);
  assert.equal((await run(token("1"), "/api/v1/users")).status, 200);
});

test("guards: requireAdmin / requireDashboardUser / requirePanelAccess miran el permiso de la ruta", () => {
  const call = (mw: any, auth: any, method: string, originalUrl: string) => {
    let status = 200;
    let next = false;
    const res: any = { status: (s: number) => ((status = s), res), json: () => res };
    mw({ auth, params: {}, method, originalUrl } as any, res, () => (next = true));
    return next ? 200 : status;
  };
  for (const role of ["gestion", "gestionadmin"]) {
    const auth = { id: "3", isAdmin: true, isDashboardUser: true, role };
    assert.equal(call(requireAdmin, auth, "GET", "/api/v1/users"), 403, `requireAdmin ${role}`);
    assert.equal(call(requireDashboardUser, auth, "GET", "/api/v1/users"), 403, `requireDashboardUser ${role}`);
    assert.equal(call(requireAdminRole, auth, "GET", "/api/v1/users"), 403, `requireAdminRole ${role}`);
  }
  for (const role of ["admin", "editor"]) {
    const auth = { id: "1", isAdmin: true, isDashboardUser: true, role };
    assert.equal(call(requireAdmin, auth, "GET", "/api/v1/users"), 200);
    assert.equal(call(requireDashboardUser, auth, "GET", "/api/v1/users"), 200);
  }
  // Ruta del panel sin permiso asignado: solo Admin.
  assert.equal(call(requireAdmin, { id: "2", isDashboardUser: true, role: "editor" }, "GET", "/api/v1/subscription-plans"), 403);
  assert.equal(call(requireAdmin, { id: "1", isDashboardUser: true, role: "admin" }, "GET", "/api/v1/subscription-plans"), 200);
  assert.equal(call(requirePanelAccess, { id: "2", isAdmin: true, isDashboardUser: true, role: "editor" }, "GET", "/api/v1/gestion/staff"), 403);
  assert.equal(call(requirePanelAccess, { id: "9", isAdmin: false }, "GET", "/api/v1/gestion/staff"), 403, "usuario de la app");
  assert.equal(call(requirePanelAccess, { id: "4", isDashboardUser: true, role: "gestion" }, "GET", "/api/v1/gestion/staff"), 200);
  assert.equal(call(requirePanelAccess, { id: "4", isDashboardUser: true, role: "gestion", permisos: [] }, "GET", "/api/v1/gestion/staff"), 403);
  assert.equal(call(requirePanelAccess, undefined, "GET", "/api/v1/gestion/staff"), 401);
});

test("UcDay: solo /ucday y su cuenta; nunca la app ni la gestión", async () => {
  for (const p of [...APP_PATHS, "/api/v1/gestion/staff", "/api/v1/admin-users", "/api/v1/gestion/intel/s/resumen"]) {
    await denied("7", p);
  }
  for (const p of ["/api/v1/ucday/ediciones", "/api/v1/ucday/ediciones/1/datos/empresas/2/logo/enlace", "/api/v1/admin-users/7"]) {
    const r = await allowed("7", p);
    assert.deepEqual([r.auth.role, r.auth.permisos], ["ucday", ["ucday"]]);
  }
});

test("varias secciones: Gestion + Underc0de Day y Editor + Underc0de Day (unión de lo que da cada una)", async () => {
  // Gestion + UcDay: /gestion y /ucday, nunca la app.
  await allowed("8", "/api/v1/ucday/ediciones");
  await allowed("8", "/api/v1/gestion/staff");
  for (const p of APP_PATHS) await denied("8", p);
  await denied("4", "/api/v1/ucday/ediciones");
  // Editor + UcDay: la app y /ucday, nunca la gestión.
  await allowed("9", "/api/v1/ucday/ediciones");
  await allowed("9", "/api/v1/users");
  await denied("9", "/api/v1/gestion/staff");
  await denied("2", "/api/v1/ucday/ediciones");
});

test("permisos propios: solo lo de la lista; claves inventadas o lista vacía no dan nada", async () => {
  await allowed("10", "/api/v1/commerces", "POST");
  await allowed("10", "/api/v1/gestion/dashboard");
  await denied("10", "/api/v1/categories", "POST");
  await denied("10", "/api/v1/gestion/staff");
  await denied("10", "/api/v1/users");
  for (const id of ["11", "12"]) {
    for (const p of [...APP_PATHS, "/api/v1/gestion/staff", "/api/v1/ucday/ediciones", "/api/v1/admin-users"]) await denied(id, p);
    await allowed(id, `/api/v1/admin-users/${id}`);
    await allowed(id, `/api/v1/admin-users/${id}`, "PATCH");
    await denied(id, `/api/v1/admin-users/${id}`, "DELETE");
  }
});

test("un cambio de permisos vale desde el próximo request (se leen de la base), sin token nuevo", async () => {
  const tok = token("10");
  await denied("10", "/api/v1/ucday/ediciones");
  ADMINS["10"].permisos = "comercios,ucday";
  try {
    assert.equal((await run(tok, "/api/v1/ucday/ediciones")).status, 200);
    ADMINS["10"].permisos = "";
    assert.equal((await run(tok, "/api/v1/commerces", "POST")).status, 403);
  } finally {
    ADMINS["10"].permisos = "comercios,gestion-dashboard";
  }
});

test("variantes raras de la ruta quedan afuera (lado seguro)", async () => {
  for (const p of ["/api/v1/GESTION/staff", "/api/v1/gestion//staff", "/api/v1/gestion/staff/../../users", "/api/v1/ucday/../users"]) {
    await denied("8", p);
  }
});

test("requireUcday: Admin o el permiso ucday; nadie más", async () => {
  const { requireUcday } = await import("../../RequireUcday.js");
  const call = (auth: any) => {
    let status = 200;
    let next = false;
    const res: any = { status: (s: number) => ((status = s), res), json: () => res };
    requireUcday({ auth } as any, res, () => (next = true));
    return next ? 200 : status;
  };
  assert.equal(call({ id: "1", isDashboardUser: true, role: "admin" }), 200);
  assert.equal(call({ id: "7", isDashboardUser: true, role: "ucday", permisos: ["ucday"] }), 200);
  assert.equal(call({ id: "9", isDashboardUser: true, role: "editor", permisos: ["dashboard", "ucday"] }), 200);
  assert.equal(call({ id: "2", isDashboardUser: true, role: "editor", permisos: ["dashboard"] }), 403);
  assert.equal(call({ id: "4", isDashboardUser: true, role: "gestion" }), 403);
  assert.equal(call({ id: "5", isAdmin: false, permisos: ["ucday"] }), 403, "usuario de la app");
  assert.equal(call(undefined), 401);
});
