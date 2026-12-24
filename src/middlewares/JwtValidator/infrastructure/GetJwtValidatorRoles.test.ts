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
const { requireRoles } = await import("../../RequireRoles.js");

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

const run = async (tok: string, originalUrl: string) => {
  const req: any = {
    header: (n: string) => (n.toLowerCase() === "authorization" ? `Bearer ${tok}` : undefined),
    method: "GET",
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

/** Rutas de la app (muestra de cada módulo) que un rol de gestión nunca debe alcanzar. */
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
];

test("Gestion y GestionAdmin: 403 UC-AUTH-007 en cualquier ruta de la app, sin llegar al handler", async () => {
  for (const id of ["3", "4"]) {
    for (const p of APP_PATHS) {
      const r = await run(token(id), p);
      assert.equal(r.nextCalled, false, `${id} ${p}`);
      assert.equal(r.status, 403, `${id} ${p}`);
      assert.equal(r.body.code, "UC-AUTH-007");
    }
  }
});

test("Gestion y GestionAdmin pasan a /gestion y a /admin-users[/:id], sin isAdmin", async () => {
  for (const id of ["3", "4"]) {
    for (const p of ["/api/v1/gestion/staff", "/api/v1/gestion/areas/2", "/api/v1/admin-users", `/api/v1/admin-users/${id}`]) {
      const r = await run(token(id), p);
      assert.equal(r.status, 200, `${id} ${p}`);
      assert.equal(r.auth.isDashboardUser, true);
      assert.equal(r.auth.isAdmin, false);
    }
  }
  assert.equal((await run(token("3"), "/api/v1/gestion/staff")).auth.role, "gestionadmin");
  assert.equal((await run(token("4"), "/api/v1/gestion/staff")).auth.role, "gestion");
});

test("Admin y Editor siguen igual en las rutas de la app", async () => {
  const a = await run(token("1"), "/api/v1/users");
  assert.equal(a.status, 200);
  assert.deepEqual([a.auth.isAdmin, a.auth.role], [true, "admin"]);
  const e = await run(token("2"), "/api/v1/users");
  assert.equal(e.status, 200);
  assert.deepEqual([e.auth.isAdmin, e.auth.role], [true, "editor"]);
});

test("cuenta desactivada o rol desconocido: sin permisos", async () => {
  assert.equal((await run(token("5"), "/api/v1/gestion/staff")).status, 401);
  const unknown = await run(token("6"), "/api/v1/users");
  assert.equal(unknown.auth.role, "", "un rol desconocido no es admin");
});

test("huella de contraseña: si la contraseña cambió el token deja de valer; sin huella (tokens viejos) sigue", async () => {
  const good = passwordFingerprint(HASH, SECRET);
  assert.equal((await run(token("1", { pwv: good }), "/api/v1/users")).status, 200);
  assert.equal((await run(token("1", { pwv: "0".repeat(good.length) }), "/api/v1/users")).status, 401);
  assert.equal((await run(token("1", { pwv: 123 }), "/api/v1/users")).status, 401);
  assert.equal((await run(token("1"), "/api/v1/users")).status, 200);
});

test("guards de la app rechazan los roles de gestión aunque llegaran con req.auth", () => {
  const call = (mw: any, auth: any) => {
    let status = 200;
    let next = false;
    const res: any = { status: (s: number) => ((status = s), res), json: () => res };
    mw({ auth, params: {} } as any, res, () => (next = true));
    return next ? 200 : status;
  };
  for (const role of ["gestion", "gestionadmin"]) {
    const auth = { id: "3", isAdmin: true, isDashboardUser: true, role };
    assert.equal(call(requireAdmin, auth), 403, `requireAdmin ${role}`);
    assert.equal(call(requireDashboardUser, auth), 403, `requireDashboardUser ${role}`);
    assert.equal(call(requireAdminRole, auth), 403, `requireAdminRole ${role}`);
  }
  for (const role of ["admin", "editor"]) {
    const auth = { id: "1", isAdmin: true, isDashboardUser: true, role };
    assert.equal(call(requireAdmin, auth), 200);
    assert.equal(call(requireDashboardUser, auth), 200);
  }
  const gestionOnly = requireRoles(["admin", "gestionadmin", "gestion"]);
  assert.equal(call(gestionOnly, { id: "2", isAdmin: true, isDashboardUser: true, role: "editor" }), 403);
  assert.equal(call(gestionOnly, { id: "9", isAdmin: false }), 403, "usuario de la app");
  assert.equal(call(gestionOnly, { id: "4", isAdmin: false, isDashboardUser: true, role: "gestion" }), 200);
  assert.equal(call(gestionOnly, undefined), 401);
});

test("UcDay: solo /ucday y su cuenta; nunca la app ni la gestión", async () => {
  for (const p of [...APP_PATHS, "/api/v1/gestion/staff", "/api/v1/admin-users", "/api/v1/gestion/intel/s/resumen"]) {
    const r = await run(token("7"), p);
    assert.equal(r.nextCalled, false, p);
    assert.equal(r.status, 403, p);
    assert.equal(r.body.code, "UC-AUTH-007");
  }
  for (const p of ["/api/v1/ucday/ediciones", "/api/v1/admin-users/7"]) {
    const r = await run(token("7"), p);
    assert.equal(r.status, 200, p);
    assert.deepEqual([r.auth.isAdmin, r.auth.role, r.auth.ucday], [false, "ucday", true]);
  }
});

test("accesoUcday: Gestion suma /ucday; Editor entra a /ucday; sin acceso, Gestion no", async () => {
  assert.equal((await run(token("8"), "/api/v1/ucday/ediciones")).status, 200);
  assert.equal((await run(token("8"), "/api/v1/gestion/staff")).status, 200);
  assert.equal((await run(token("8"), "/api/v1/users")).status, 403);
  assert.equal((await run(token("4"), "/api/v1/ucday/ediciones")).status, 403);
  const e = await run(token("9"), "/api/v1/ucday/ediciones");
  assert.deepEqual([e.status, e.auth.ucday, e.auth.isAdmin], [200, true, true]);
  assert.equal((await run(token("2"), "/api/v1/ucday/ediciones")).auth.ucday, false);
  assert.equal((await run(token("1"), "/api/v1/ucday/ediciones")).auth.ucday, true);
});

test("requireUcday: Admin, UcDay o accesoUcday; nadie más", async () => {
  const { requireUcday } = await import("../../RequireUcday.js");
  const call = (auth: any) => {
    let status = 200;
    let next = false;
    const res: any = { status: (s: number) => ((status = s), res), json: () => res };
    requireUcday({ auth } as any, res, () => (next = true));
    return next ? 200 : status;
  };
  assert.equal(call({ id: "1", isDashboardUser: true, role: "admin" }), 200);
  assert.equal(call({ id: "7", isDashboardUser: true, role: "ucday", ucday: true }), 200);
  assert.equal(call({ id: "9", isDashboardUser: true, role: "editor", ucday: true }), 200);
  assert.equal(call({ id: "2", isDashboardUser: true, role: "editor", ucday: false }), 403);
  assert.equal(call({ id: "4", isDashboardUser: true, role: "gestion" }), 403);
  assert.equal(call({ id: "5", isAdmin: false, ucday: true }), 403, "usuario de la app");
  assert.equal(call(undefined), 401);
  for (const mw of [requireAdmin, requireDashboardUser]) {
    let status = 200;
    const res: any = { status: (s: number) => ((status = s), res), json: () => res };
    mw({ auth: { id: "7", isAdmin: true, isDashboardUser: true, role: "ucday" } } as any, res, () => (status = 200));
    assert.equal(status, 403);
  }
});
