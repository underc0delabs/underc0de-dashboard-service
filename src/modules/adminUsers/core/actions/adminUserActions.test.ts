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
  // GestionAdmin incluye administrar cuentas: eso solo lo da un Admin.
  await rejects(edit.execute({ role: "gestionadmin" }, "4", GADMIN), "UC-ADM-003", 403);
  await edit.execute({ username: "lucas2" }, "4", GADMIN);
  assert.equal(repo.db[3].rol, "Gestion");
  assert.equal(repo.db[3].username, "lucas2");
});

test("edición: nadie se desactiva ni se cambia el rol; el último Admin activo no se baja", async () => {
  const repo = seed();
  const edit = EditAdminUserAction(repo as any, hash);
  await rejects(edit.execute({ status: false }, "1", ADMIN), "UC-ADM-004");
  await rejects(edit.execute({ role: "editor" }, "1", ADMIN), "UC-ADM-004");
  // Quien no es Admin edita su cuenta como perfil: estado, rol y permisos propios se ignoran.
  await edit.execute({ status: false, role: "gestion", permisos: ["ucday"] }, "3", GADMIN);
  assert.equal(repo.db[2].status, true);
  assert.equal(repo.db[2].rol, "GestionAdmin");
  assert.equal(repo.db[2].permisos, undefined);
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

/* ---------- Permisos por página ---------- */

const seedPerms = () =>
  memoryRepo([
    { id: 1, name: "Dueño", email: "admin@x.com", rol: "Admin", permisos: "" },
    // Encargada: administra cuentas y tiene Comercios y Underc0de Day.
    { id: 20, name: "Encargada", email: "enc@x.com", rol: "Editor", permisos: "comercios,ucday,admins" },
    { id: 21, name: "Solo comercios", email: "c@x.com", rol: "Editor", permisos: "comercios" },
    { id: 22, name: "Comercios y categorías", email: "cc@x.com", rol: "Editor", permisos: "comercios,categorias" },
    { id: 23, name: "Par", email: "par@x.com", rol: "Editor", permisos: "comercios,admins" },
    { id: 24, name: "Gestión vieja", email: "g@x.com", rol: "Gestion", permisos: null, accesoUcday: true },
  ]);
const ENC = { id: "20", role: "editor", permisos: ["comercios", "ucday", "admins"] };

test("permisos: Admin crea con lista o plantilla; claves inventadas son 400; accesoUcday sigue a la lista", async () => {
  const repo = seedPerms();
  const save = SaveUserAction(repo as any, hash);
  const a = await save.execute({ name: "A", email: "a@a.com", password: PASS, permisos: ["ucday", "gestion-staff"] }, ADMIN);
  assert.deepEqual(a.permisos, ["ucday", "gestion-staff"]);
  assert.equal(a.accesoUcday, undefined, "la API no expone la columna vieja");
  const row = repo.db.find((r) => r.email === "a@a.com")!;
  assert.equal(row.permisos, "ucday,gestion-staff");
  assert.equal(row.accesoUcday, true);
  const b = await save.execute({ name: "B", email: "b@a.com", password: PASS, preset: "Gestion" }, ADMIN);
  assert.equal(b.rol, "Gestion");
  assert.ok(b.permisos.includes("gestion-staff") && !b.permisos.includes("admins"));
  await rejects(save.execute({ name: "C", email: "c@a.com", password: PASS, permisos: ["root"] }, ADMIN), "UC-ADM-002", 400);
  await rejects(save.execute({ name: "C", email: "c@a.com", password: PASS, preset: "Nada" }, ADMIN), "UC-ADM-002", 400);
  await rejects(save.execute({ name: "C", email: "c@a.com", password: PASS, permisos: [{}] }, ADMIN), "UC-ADM-002", 400);
  await rejects(save.execute({ name: "C", email: "c@a.com", password: PASS }, ADMIN), "UC-ADM-002", 400);
  const adm = await save.execute({ name: "D", email: "d@a.com", password: PASS, role: "admin" }, ADMIN);
  assert.equal(adm.rol, "Admin");
});

test("permisos: quien administra cuentas sin ser Admin solo da lo que tiene, nunca Admin ni administrar cuentas", async () => {
  const repo = seedPerms();
  const save = SaveUserAction(repo as any, hash);
  const ok = await save.execute({ name: "N", email: "n@a.com", password: PASS, permisos: ["comercios", "ucday"] }, ENC);
  assert.deepEqual(ok.permisos, ["comercios", "ucday"]);
  for (const body of [
    { permisos: ["categorias"] },
    { permisos: ["comercios", "admins"] },
    { role: "admin" },
    { role: "admin", permisos: [] },
    { preset: "Editor" },
    { role: "gestionadmin" },
  ]) {
    await rejects(save.execute({ name: "X", email: "x@a.com", password: PASS, ...body }, ENC), "UC-ADM-003", 403);
  }
  // Sin el permiso "admins" no se crean cuentas.
  await rejects(save.execute({ name: "X", email: "x@a.com", password: PASS, permisos: [] }, EDITOR), "UC-ADM-003", 403);
  await rejects(save.execute({ name: "X", email: "x@a.com", password: PASS, permisos: [] }, { id: "21", role: "editor", permisos: ["comercios"] }), "UC-ADM-003", 403);
});

test("permisos: solo edita y borra cuentas con permisos que tiene todos; nunca Admin ni la propia", async () => {
  const repo = seedPerms();
  const edit = EditAdminUserAction(repo as any, hash);
  const remove = RemoveUserAction(repo as any);
  const byId = GetAdminUserByIdAction(repo as any);
  // 21 (comercios) ⊆ ENC: puede sumarle Underc0de Day y sacarle Comercios.
  await edit.execute({ permisos: ["ucday"] }, "21", ENC);
  assert.equal(repo.db.find((r) => r.id === 21)!.permisos, "ucday");
  await rejects(edit.execute({ permisos: ["ucday", "categorias"] }, "21", ENC), "UC-ADM-003", 403);
  await rejects(edit.execute({ permisos: ["ucday", "admins"] }, "21", ENC), "UC-ADM-003", 403);
  await rejects(edit.execute({ role: "admin" }, "21", ENC), "UC-ADM-003", 403);
  // 22 tiene categorías (que ENC no tiene): ni verla, ni editarla, ni borrarla.
  await rejects(edit.execute({ name: "x" }, "22", ENC), "UC-ADM-003", 403);
  await rejects(edit.execute({ password: "otra-clave-larga-999" }, "22", ENC), "UC-ADM-003", 403);
  await rejects(remove.execute("22", ENC), "UC-ADM-003", 403);
  await rejects(byId.execute("22", ENC), "UC-ADM-003", 403);
  // Admin: nunca.
  await rejects(edit.execute({ name: "x" }, "1", ENC), "UC-ADM-003", 403);
  await rejects(edit.execute({ password: "otra-clave-larga-999" }, "1", ENC), "UC-ADM-003", 403);
  await rejects(remove.execute("1", ENC), "UC-ADM-003", 403);
  // Su propia cuenta: perfil (nombre y contraseña); permisos, rol y estado se ignoran.
  await edit.execute({ name: "Enc 2", permisos: ["comercios", "ucday", "admins", "categorias"], role: "admin", status: false }, "20", ENC);
  const me = repo.db.find((r) => r.id === 20)!;
  assert.deepEqual([me.name, me.permisos, me.rol, me.status], ["Enc 2", "comercios,ucday,admins", "Editor", true]);
  // Un par que también administra cuentas: solo lo toca un Admin (ni editarlo, ni su contraseña, ni borrarlo).
  await rejects(edit.execute({ permisos: ["comercios"] }, "23", ENC), "UC-ADM-003", 403);
  await rejects(edit.execute({ password: "otra-clave-larga-999" }, "23", ENC), "UC-ADM-003", 403);
  await rejects(edit.execute({ status: true }, "23", ENC), "UC-ADM-003", 403);
  await rejects(remove.execute("23", ENC), "UC-ADM-003", 403);
  // Cuenta vieja sin lista (Gestion + accesoUcday): tiene gestión, que ENC no tiene.
  await rejects(edit.execute({ name: "x" }, "24", ENC), "UC-ADM-003", 403);
  await remove.execute("21", ENC);
  assert.equal(repo.db.some((r) => r.id === 21), false);
});

test("permisos: el listado de quien no es Admin muestra la suya y las que administra", async () => {
  const repo = seedPerms();
  const list = GetAllUsersAction(repo as any);
  const mine = await list.execute({ rol: "Admin" }, ENC);
  assert.deepEqual(mine.users.map((u: any) => u.id).sort((a: number, b: number) => a - b), [20, 21]);
  assert.equal(mine.pagination.total, 2);
  assert.ok(mine.users.every((u: any) => Array.isArray(u.permisos) && u.accesoUcday === undefined && u.password === undefined));
  await rejects(list.execute({}, { id: "21", role: "editor", permisos: ["comercios"] }), "UC-ADM-003", 403);
  const all = await list.execute({}, ADMIN);
  assert.equal(all.users.length, 6);
  const old = all.users.find((u: any) => u.id === 24);
  assert.ok(old.permisos.includes("gestion-staff") && old.permisos.includes("ucday"), "sin lista: plantilla del rol + accesoUcday");
  assert.equal(all.users.find((u: any) => u.id === 1).permisos.length > 40, true, "Admin: todas");
});

test("permisos: el login devuelve la lista para armar el menú", async () => {
  const repo = seedPerms();
  const login = LoginUserAction(repo as any, hash);
  const r = await login.execute({ email: "enc@x.com", password: PASS });
  assert.deepEqual(r.user.permisos, ["comercios", "ucday", "admins"]);
  assert.equal(r.user.accesoUcday, undefined);
});
