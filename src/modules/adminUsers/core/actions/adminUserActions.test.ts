import assert from "node:assert/strict";
import test from "node:test";
import jwt from "jsonwebtoken";

// La configuración se lee al importar: definirla antes de cargar las acciones.
process.env.SECRETPRIVATEKEY = "test-admin-secret";

const { SaveUserAction } = await import("./SaveUserAction.js");
const { EditAdminUserAction } = await import("./EditUserAction.js");
const { RemoveUserAction } = await import("./RemoveUserAction.js");
const { GetAllUsersAction } = await import("./GetAllUsersAction.js");
const { GetAdminUserByIdAction } = await import("./GetUserByIdAction.js");
const { LoginUserAction } = await import("./LoginUserAction.js");
const { BcryptHashService } = await import("../../infrastructure/services/BcryptHashService.js");

const hash = BcryptHashService();
const PASS = "una-clave-larga-123";
const H = hash.hash(PASS);

/** Repositorio en memoria con la misma interfaz que AdminUserRepository. */
const memoryRepo = (rows: any[]) => {
  const db = rows.map((r) => ({ status: true, username: null, gestionLegacyId: null, password: H, ...r }));
  const strip = (r: any) => {
    if (!r) return null;
    const { password, gestionLegacyId, ...rest } = r;
    return { ...rest };
  };
  let nextId = Math.max(0, ...db.map((r) => r.id)) + 1;
  return {
    db,
    async save(u: any) {
      const row = { id: nextId++, ...u };
      db.push(row);
      return strip(row);
    },
    async edit(changes: any, id: string) {
      const row = db.find((r) => String(r.id) === String(id));
      if (row) Object.assign(row, changes);
      return [row ? 1 : 0];
    },
    async remove(id: string) {
      const i = db.findIndex((r) => String(r.id) === String(id));
      if (i >= 0) db.splice(i, 1);
      return i >= 0 ? 1 : 0;
    },
    async get(_q: any, scope?: { roles?: readonly string[] }) {
      const users = db.filter((r) => !scope?.roles || scope.roles.includes(r.rol)).map(strip);
      return { users, pagination: { total: users.length } };
    },
    async getById(id: string) {
      return strip(db.find((r) => String(r.id) === String(id)));
    },
    async getOne(q: any, includePassword = false) {
      const row = db.find((r) => Object.keys(q).every((k) => String(r[k]) === String(q[k])));
      return includePassword ? (row ? { ...row } : null) : strip(row);
    },
    async getByUsername(u: string, includePassword = false) {
      const row = db.find((r) => r.username && r.username.toLowerCase() === u.toLowerCase());
      return includePassword ? (row ? { ...row } : null) : strip(row);
    },
    async findConflict({ email, username, excludeId }: any) {
      for (const r of db) {
        if (excludeId != null && String(r.id) === String(excludeId)) continue;
        if (email && r.email === email) return "email" as const;
        if (username && r.username && r.username.toLowerCase() === String(username).toLowerCase()) return "username" as const;
      }
      return null;
    },
    async countActiveByRole(rol: string, excludeId?: any) {
      return db.filter((r) => r.rol === rol && r.status !== false && String(r.id) !== String(excludeId)).length;
    },
  };
};

const seed = () =>
  memoryRepo([
    { id: 1, name: "Dueño", email: "admin@x.com", rol: "Admin" },
    { id: 2, name: "Editora", email: "editor@x.com", rol: "Editor" },
    { id: 3, name: "Anto", email: "anto@gestion.underc0de.invalid", username: "Anto", rol: "GestionAdmin" },
    { id: 4, name: "Lucas", email: "lucas@gestion.underc0de.invalid", username: "Lucas", rol: "Gestion" },
  ]);

const ADMIN = { id: "1", role: "admin" };
const EDITOR = { id: "2", role: "editor" };
const GADMIN = { id: "3", role: "gestionadmin" };
const GSTAFF = { id: "4", role: "gestion" };

const rejects = async (p: Promise<unknown>, code: string, status?: number) => {
  await assert.rejects(p, (e: any) => {
    assert.equal(e.code, code, e.message);
    if (status) assert.equal(e.status, status);
    return true;
  });
};

test("alta: el rol es obligatorio y uno desconocido no da Admin", async () => {
  const repo = seed();
  const save = SaveUserAction(repo as any, hash);
  await rejects(save.execute({ name: "X", email: "x@x.com", password: PASS }, ADMIN), "UC-ADM-002", 400);
  await rejects(save.execute({ name: "X", email: "x@x.com", password: PASS, role: "root" }, ADMIN), "UC-ADM-002", 400);
  const u = await save.execute({ name: "X", email: "x@x.com", password: PASS, role: "editor", id: 99, gestionLegacyId: 7, createdAt: "2000-01-01" }, ADMIN);
  assert.equal(u.rol, "Editor");
  assert.notEqual(u.id, 99, "el id no sale del body");
  assert.equal(repo.db.find((r) => r.email === "x@x.com")!.gestionLegacyId ?? null, null);
  assert.equal(u.password, undefined);
});

test("alta: GestionAdmin solo crea cuentas de gestión; con usuario y sin email usa un email reservado", async () => {
  const repo = seed();
  const save = SaveUserAction(repo as any, hash);
  await rejects(save.execute({ name: "X", email: "x@x.com", password: PASS, role: "admin" }, GADMIN), "UC-ADM-003", 403);
  await rejects(save.execute({ name: "X", email: "x@x.com", password: PASS, role: "editor" }, GADMIN), "UC-ADM-003", 403);
  const u = await save.execute({ name: "Nuevo", username: "nuevo.staff", password: PASS, role: "gestion" }, GADMIN);
  assert.equal(u.rol, "Gestion");
  assert.equal(u.email, "nuevo.staff@gestion.underc0de.invalid");
  await rejects(save.execute({ name: "Otro", username: "NUEVO.staff", password: PASS, role: "gestion" }, GADMIN), "UC-ADM-006", 409);
  await rejects(save.execute({ name: "Otro", password: PASS, role: "gestion" }, GADMIN), "UC-ADM-002", 400);
  await rejects(save.execute({ name: "Otro", username: "corto", password: "123", role: "gestion" }, GADMIN), "UC-ADM-002", 400);
  await rejects(save.execute({ name: "Otro", username: "a b", password: PASS, role: "gestion" }, GADMIN), "UC-ADM-002", 400);
});

test("edición: sin role no cambia el rol (antes pasaba a Admin) y un rol inválido es 400", async () => {
  const repo = seed();
  const edit = EditAdminUserAction(repo as any, hash);
  await edit.execute({ name: "Editora 2" }, "2", ADMIN);
  assert.equal(repo.db[1].rol, "Editor");
  await rejects(edit.execute({ role: "superadmin" }, "2", ADMIN), "UC-ADM-002", 400);
  assert.equal(repo.db[1].rol, "Editor");
  await edit.execute({ role: "gestionadmin" }, "2", ADMIN);
  assert.equal(repo.db[1].rol, "GestionAdmin");
});

test("edición: Editor y Gestion solo cambian nombre y contraseña propios", async () => {
  const repo = seed();
  const edit = EditAdminUserAction(repo as any, hash);
  await rejects(edit.execute({ name: "x" }, "1", EDITOR), "UC-ADM-003", 403);
  await rejects(edit.execute({ name: "x" }, "3", GSTAFF), "UC-ADM-003", 403);
  await edit.execute({ name: "Lucas P", role: "admin", rol: "Admin", status: false, email: "a@b.com", username: "root" }, "4", GSTAFF);
  const me = repo.db.find((r) => r.id === 4)!;
  assert.equal(me.name, "Lucas P");
  assert.equal(me.rol, "Gestion", "no se sube el rol");
  assert.equal(me.status, true);
  assert.equal(me.username, "Lucas");
  await edit.execute({ role: "admin" }, "2", EDITOR);
  assert.equal(repo.db[1].rol, "Editor");
});

test("edición: GestionAdmin no toca cuentas de la app ni asigna roles de la app", async () => {
  const repo = seed();
  const edit = EditAdminUserAction(repo as any, hash);
  await rejects(edit.execute({ name: "x" }, "1", GADMIN), "UC-ADM-003", 403);
  await rejects(edit.execute({ name: "x" }, "2", GADMIN), "UC-ADM-003", 403);
  await rejects(edit.execute({ role: "admin" }, "4", GADMIN), "UC-ADM-003", 403);
  await rejects(edit.execute({ role: "editor" }, "4", GADMIN), "UC-ADM-003", 403);
  await edit.execute({ role: "gestionadmin", username: "lucas2" }, "4", GADMIN);
  assert.equal(repo.db[3].rol, "GestionAdmin");
  assert.equal(repo.db[3].username, "lucas2");
});

test("edición: nadie se desactiva ni se cambia el rol; el último Admin activo no se baja", async () => {
  const repo = seed();
  const edit = EditAdminUserAction(repo as any, hash);
  await rejects(edit.execute({ status: false }, "1", ADMIN), "UC-ADM-004");
  await rejects(edit.execute({ role: "editor" }, "1", ADMIN), "UC-ADM-004");
  await rejects(edit.execute({ status: false }, "3", GADMIN), "UC-ADM-004");
  await rejects(edit.execute({ role: "gestion" }, "3", GADMIN), "UC-ADM-004");
  // Otro Admin baja al único Admin activo restante.
  repo.db.push({ id: 5, name: "Admin2", email: "a2@x.com", rol: "Admin", status: true, username: null, gestionLegacyId: null, password: H });
  await edit.execute({ status: false }, "5", ADMIN);
  await rejects(edit.execute({ role: "editor" }, "1", { id: "5", role: "admin" }), "UC-ADM-005", 409);
});

test("edición: cambiar tu contraseña pide la actual; otra persona no", async () => {
  const repo = seed();
  const edit = EditAdminUserAction(repo as any, hash);
  const NEW = "otra-clave-larga-456";
  await rejects(edit.execute({ password: NEW }, "4", GSTAFF), "UC-ADM-007");
  await rejects(edit.execute({ password: NEW, currentPassword: "mal" }, "4", GSTAFF), "UC-ADM-007");
  await rejects(edit.execute({ password: "corta", currentPassword: PASS }, "4", GSTAFF), "UC-ADM-002");
  const r = await edit.execute({ password: NEW, currentPassword: PASS }, "4", GSTAFF);
  assert.equal(r.passwordChangedBySelf, true);
  assert.ok(hash.compare(NEW, repo.db[3].password));
  const r2 = await edit.execute({ password: PASS }, "4", GADMIN);
  assert.equal(r2.passwordChangedBySelf, undefined);
  assert.ok(hash.compare(PASS, repo.db[3].password));
});

test("baja: no a uno mismo, solo cuentas que tu rol administra, nunca el último Admin", async () => {
  const repo = seed();
  const remove = RemoveUserAction(repo as any);
  await rejects(remove.execute("3", GADMIN), "UC-ADM-004");
  await rejects(remove.execute("1", GADMIN), "UC-ADM-003", 403);
  await rejects(remove.execute("2", GADMIN), "UC-ADM-003", 403);
  await rejects(remove.execute("abc", ADMIN), "UC-ADM-404", 404);
  await remove.execute("4", GADMIN);
  assert.equal(repo.db.some((r) => r.id === 4), false);
  repo.db.push({ id: 6, name: "A", email: "a6@x.com", rol: "Admin", status: true, username: null, gestionLegacyId: null, password: H });
  await remove.execute("1", { id: "6", role: "admin" });
  await rejects(remove.execute("6", { id: "2", role: "admin" }), "UC-ADM-005", 409);
});

test("listado y detalle: GestionAdmin solo ve cuentas de gestión", async () => {
  const repo = seed();
  const all = await GetAllUsersAction(repo as any).execute({}, GADMIN);
  assert.deepEqual(all.users.map((u: any) => u.id).sort(), [3, 4]);
  const everyone = await GetAllUsersAction(repo as any).execute({}, ADMIN);
  assert.equal(everyone.users.length, 4);
  const byId = GetAdminUserByIdAction(repo as any);
  await rejects(byId.execute("1", GADMIN), "UC-ADM-003", 403);
  assert.equal((await byId.execute("4", GADMIN)).id, 4);
  assert.equal((await byId.execute("4", GSTAFF)).id, 4);
  await rejects(byId.execute("3", GSTAFF), "UC-ADM-003", 403);
});

test("login: por email o por usuario (sin distinguir mayúsculas), mismo error si no existe", async () => {
  const repo = seed();
  const login = LoginUserAction(repo as any, hash);
  const a = await login.execute({ email: "admin@x.com", password: PASS });
  assert.equal(a.user.role, "Admin");
  const decoded: any = jwt.verify(a.token, "test-admin-secret");
  assert.equal(decoded.typ, "admin");
  assert.equal(typeof decoded.pwv, "string");
  assert.equal(JSON.stringify(decoded).includes(H), false, "el token no lleva el hash");
  const b = await login.execute({ login: "lucas", password: PASS });
  assert.equal(b.user.role, "Gestion");
  assert.equal(b.user.username, "Lucas");
  for (const creds of [
    { login: "lucas", password: "mal" },
    { login: "nadie", password: PASS },
    { email: "nadie@x.com", password: PASS },
    { email: { $ne: "" } as any, password: PASS },
  ]) {
    await assert.rejects(login.execute(creds as any), (e: any) => e.name === "WrongCredentialsException");
  }
  repo.db[3].status = false;
  await assert.rejects(login.execute({ login: "Lucas", password: PASS }), (e: any) => e.name === "UserNotActiveException");
  repo.db[3].status = true;
  repo.db[3].rol = "Inventado";
  await assert.rejects(login.execute({ login: "Lucas", password: PASS }), (e: any) => e.name === "WrongCredentialsException");
});
