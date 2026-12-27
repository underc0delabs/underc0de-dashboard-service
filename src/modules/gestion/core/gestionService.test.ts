import assert from "node:assert/strict";
import test from "node:test";
import { cleanIds, likePattern, parseAreaInput, parseStaffFilters, parseStaffInput } from "./domain/gestionInput.js";
import { GestionForeignKeyError, GestionService, type IGestionRepository, type StaffRow } from "./gestionService.js";
import { emailKey, nameKey, parseBusqueda, parseVinculo, phoneKey, staffParaCuenta, sugerir, type CandidataMiembro } from "./domain/staffMiembros.js";

const NOW = new Date("2026-12-24T15:00:00Z");

const fails = (fn: () => unknown, ...fragments: string[]) => {
  assert.throws(fn, (e: any) => {
    assert.equal(e.code, "UC-GES-001");
    assert.equal(e.status, 400);
    for (const f of fragments) assert.ok(e.message.includes(f), `"${e.message}" incluye "${f}"`);
    return true;
  });
};

test("staff: obligatorios, email, fecha válida y no futura (como staff.php)", () => {
  fails(() => parseStaffInput({}, NOW), "nombre y apellido es obligatorio", "teléfono es obligatorio");
  fails(() => parseStaffInput({ nombreApellido: "A", telefono: "1", email: "no-mail" }, NOW), "email");
  fails(() => parseStaffInput({ nombreApellido: "A", telefono: "1", fechaNacimiento: "2026-02-30" }, NOW), "no es válida");
  fails(() => parseStaffInput({ nombreApellido: "A", telefono: "1", fechaNacimiento: "2026-12-25" }, NOW), "futura");
  fails(() => parseStaffInput({ nombreApellido: "A", telefono: "1", estado: "borrado" }, NOW), "estado");
  fails(() => parseStaffInput({ nombreApellido: "x".repeat(151), telefono: "1" }, NOW), "150");
  fails(() => parseStaffInput({ nombreApellido: "A", telefono: "1", areaIds: "1,2" }, NOW), "áreas");
  const ok = parseStaffInput(
    { nombreApellido: "  Ana  ", telefono: " 11 ", email: "", fechaNacimiento: "2026-12-24", areaIds: [3, "3", 0, -1, "x", 4], id: 9, legacyId: 5 },
    NOW,
  );
  assert.deepEqual(ok, {
    nombreApellido: "Ana",
    telefono: "11",
    email: null,
    fechaNacimiento: "2026-12-24",
    estado: "activo",
    areaIds: [3, 4],
  });
  assert.equal(parseStaffInput({ nombreApellido: "A", telefono: "1", estado: false }, NOW).estado, "inactivo");
});

test("áreas: nombre obligatorio, encargado opcional y numérico", () => {
  assert.throws(() => parseAreaInput({ nombre: " " }), /obligatorio/);
  assert.throws(() => parseAreaInput({ nombre: "Prensa", encargadoId: "abc" }), /encargado/);
  assert.deepEqual(parseAreaInput({ nombre: " Prensa ", encargadoId: "" }), { nombre: "Prensa", encargadoId: null });
  assert.deepEqual(parseAreaInput({ nombre: "Prensa", encargadoId: "7" }), { nombre: "Prensa", encargadoId: 7 });
});

test("filtros y búsqueda: lo inválido se ignora y el LIKE escapa comodines", () => {
  assert.deepEqual(parseStaffFilters({ q: "  ", areaId: "x", estado: "todos" }), { q: null, areaId: null, estado: null });
  assert.deepEqual(parseStaffFilters({ q: "ana", areaId: "2", estado: "inactivo" }), { q: "ana", areaId: 2, estado: "inactivo" });
  assert.equal(likePattern("50%_a\\b"), "%50\\%\\_a\\\\b%");
  assert.deepEqual(cleanIds(["1", 1, "99999999999", null]), [1]);
});

const fakeRepo = (overrides: Partial<IGestionRepository> = {}): IGestionRepository & { saved: any[] } => {
  const saved: any[] = [];
  return {
    saved,
    listStaff: async () => [],
    getStaff: async (id) => ({ id, nombreApellido: "A", telefono: "1", email: null, fechaNacimiento: null, estado: "activo", areas: [] }),
    saveStaff: async (id, data) => {
      saved.push([id, data]);
      return id ?? 10;
    },
    deleteStaff: async () => true,
    existingAreaIds: async (ids) => ids.filter((i) => i < 100),
    staffExists: async (id) => id < 100,
    listAreas: async () => [],
    getArea: async (id) => ({ id, nombre: "X", encargadoId: null, encargado: null, miembros: 0 }),
    saveArea: async (id) => id ?? 20,
    deleteArea: async () => true,
    candidatasMiembro: async () => [],
    setStaffMiembro: async () => "ok",
    buscarMiembros: async () => [],
    setStaffDeUsuario: async () => ({ accion: "sin-cambios", staffId: null }),
    ...overrides,
  };
};

test("servicio: áreas o encargado inexistentes son 400 UC-GES-002 sin guardar", async () => {
  const repo = fakeRepo();
  const svc = GestionService(repo, () => NOW);
  await assert.rejects(svc.createStaff({ nombreApellido: "A", telefono: "1", areaIds: [1, 200] }), (e: any) => e.code === "UC-GES-002");
  assert.equal(repo.saved.length, 0);
  await assert.rejects(svc.createArea({ nombre: "A", encargadoId: 500 }), (e: any) => e.code === "UC-GES-002");
  const s = await svc.createStaff({ nombreApellido: "A", telefono: "1", areaIds: [1, 2] });
  assert.equal(s.id, 10);
  assert.deepEqual(repo.saved[0][1].areaIds, [1, 2]);
});

test("servicio: ids de ruta inválidos o inexistentes son 404; FK al borrar es 409", async () => {
  const svc = GestionService(
    fakeRepo({
      getStaff: async () => null,
      saveStaff: async () => null,
      deleteStaff: async (id) => {
        if (id === 2) throw new GestionForeignKeyError();
        return id === 1;
      },
    }),
    () => NOW,
  );
  for (const p of [svc.getStaff("abc"), svc.getStaff("1"), svc.updateStaff("9", { nombreApellido: "A", telefono: "1" }), svc.deleteStaff("3"), svc.deleteStaff("1 OR 1=1")]) {
    await assert.rejects(p, (e: any) => e.code === "UC-GES-404" && e.status === 404);
  }
  await assert.rejects(svc.deleteStaff("2"), (e: any) => e.code === "UC-GES-409" && e.status === 409);
  assert.deepEqual(await svc.deleteStaff("1"), { id: 1 });
});

const cand = (id: number, name: string, lastname: string, phone: string | null, email: string | null): CandidataMiembro => ({
  id,
  name,
  lastname,
  username: `u${id}`,
  avatar: null,
  phone,
  email,
});

test("staff ↔ miembros: claves de teléfono, email y nombre", () => {
  assert.equal(phoneKey("+54 9 11 4567-8901"), "45678901");
  assert.equal(phoneKey("011 15 4567 8901"), "45678901");
  assert.equal(phoneKey("1234"), null);
  assert.equal(phoneKey("00000000"), null);
  assert.equal(emailKey(" Ana@Mail.com "), "ana@mail.com");
  assert.equal(emailKey("no-mail"), null);
  assert.equal(nameKey("  Máximo  ÉLST "), "maximo elst");
  assert.equal(nameKey("Ana"), null);
});

test("staff ↔ miembros: sugerencias por teléfono, email o nombre completo, sin exponer contacto", () => {
  const staff = { id: 85, nombreApellido: "Lucas Pages", telefono: "+54 9 11 4567-8901", email: null };
  const out = sugerir(staff, [
    cand(1747, "Lucas", "Tuma", "1145678901", "x@y.com"),
    cand(2, "Lucas Pages", "Pages", "011 4567 8901", null),
    cand(3, "Otro", "Nombre", "999", null),
    cand(4, "Lucas", "Perez", null, null),
  ]);
  assert.deepEqual(out.map((s) => s.id), [2, 1747]);
  assert.deepEqual(out[0], { id: 2, nombre: "Lucas Pages Pages", username: "u2", avatar: null, motivos: ["telefono"] });
  assert.ok(!("phone" in out[0]) && !("email" in out[0]));
  // Solo por nombre: completo y exacto (sin tildes).
  const porNombre = sugerir({ id: 53, nombreApellido: "Ricardo Vázquez", telefono: "1", email: null }, [
    cand(212, "Ricardo", "Vazquez", null, null),
    cand(213, "Ricardo", "Vazquez Perez", null, null),
  ]);
  assert.deepEqual(porNombre.map((s) => [s.id, s.motivos]), [[212, ["nombre"]]]);
  const porMail = sugerir({ id: 1, nombreApellido: "A B", telefono: "", email: "ANA@x.com" }, [cand(9, "Z", "Q", null, "ana@x.com")]);
  assert.deepEqual(porMail[0].motivos, ["email"]);
});

test("staff ↔ miembros: body del vínculo y búsqueda", () => {
  assert.equal(parseVinculo({ usuarioId: null }), null);
  assert.equal(parseVinculo({ usuarioId: "528" }), 528);
  for (const b of [{}, null, { usuarioId: "1 OR 1=1" }, { usuarioId: -3 }, { usuarioId: 1.5 }, { usuarioId: [1] }]) {
    assert.throws(() => parseVinculo(b), (e: any) => e.code === "UC-GES-001" && e.status === 400);
  }
  assert.equal(parseBusqueda({ q: " a " }), null);
  assert.equal(parseBusqueda({ q: "an" }), "an");
  assert.equal(parseBusqueda({ q: "x".repeat(300) })?.length, 100);
});

test("servicio: el vínculo solo con withMiembros; sugerencias solo para los no vinculados", async () => {
  const row = (id: number, usuarioId: number | null): StaffRow => ({
    id,
    nombreApellido: id === 1 ? "Ana Paz" : "Beto Sol",
    telefono: "1145678901",
    email: null,
    fechaNacimiento: null,
    estado: "activo",
    areas: [],
    usuarioId,
    miembro: usuarioId ? { id: usuarioId, nombre: "Ana Paz", username: "ana", avatar: null } : null,
  });
  let pedidas: number[] = [];
  const repo = fakeRepo({
    listStaff: async () => [row(1, 50), row(2, null)],
    getStaff: async (id) => row(id, null),
    candidatasMiembro: async (st) => {
      pedidas = st.map((s) => s.id);
      return [cand(77, "Beto", "Sol", "45678901", null)];
    },
  });
  const svc = GestionService(repo, () => NOW);
  const sin = await svc.listStaff({});
  assert.ok(sin.every((r) => !("miembro" in r) && !("usuarioId" in r) && !("sugerencias" in r)));
  assert.ok(!("miembro" in (await svc.getStaff("2"))));
  const con = await svc.listStaff({}, { withMiembros: true });
  assert.deepEqual(pedidas, [2]);
  assert.equal(con[0].miembro?.id, 50);
  assert.equal(con[0].sugerencias, undefined);
  assert.deepEqual(con[1].sugerencias?.map((s) => s.id), [77]);
});

test("servicio: vincular valida ids y traduce los resultados del repositorio", async () => {
  const calls: Array<[number, number | null]> = [];
  let next: any = "ok";
  const svc = GestionService(
    fakeRepo({
      setStaffMiembro: async (id, u) => {
        calls.push([id, u]);
        return next;
      },
    }),
    () => NOW,
  );
  await svc.vincularMiembro("4", { usuarioId: 9 });
  await svc.vincularMiembro("4", { usuarioId: null });
  assert.deepEqual(calls, [[4, 9], [4, null]]);
  await assert.rejects(svc.vincularMiembro("x", { usuarioId: 9 }), (e: any) => e.status === 404);
  next = "staff-no-existe";
  await assert.rejects(svc.vincularMiembro("4", { usuarioId: 9 }), (e: any) => e.code === "UC-GES-404");
  next = "usuario-no-existe";
  await assert.rejects(svc.vincularMiembro("4", { usuarioId: 9 }), (e: any) => e.code === "UC-GES-002" && e.status === 400);
  next = "ya-vinculado";
  await assert.rejects(svc.vincularMiembro("4", { usuarioId: 9 }), (e: any) => e.code === "UC-GES-003" && e.status === 409);
  assert.deepEqual(await svc.buscarMiembros({ q: "a" }), []);
});

test("staffParaCuenta: vincula solo a la misma persona, sin adivinar entre varias", () => {
  const cuenta = { id: 9, name: "Nicolás", lastname: "Raso", username: "1ncub0", avatar: null, phone: "+54 9 261 5082373", email: "N@x.com" };
  const s = (id: number, nombreApellido: string, telefono: string | null, email: string | null) => ({ id, nombreApellido, telefono, email });
  // teléfono (últimos 8) o email ganan al nombre
  assert.equal(staffParaCuenta(cuenta, [s(1, "Nicolas Raso", "1", null), s(2, "Otro", "2615082373", null)]), 2);
  assert.equal(staffParaCuenta(cuenta, [s(3, "Otro", "", "n@x.com ")]), 3);
  // por nombre, solo si es único
  assert.equal(staffParaCuenta(cuenta, [s(4, "Nicolas  Raso", "", null)]), 4);
  assert.equal(staffParaCuenta(cuenta, [s(4, "Nicolas Raso", "", null), s(5, "nicolás raso", "", null)]), null);
  // dos con el mismo teléfono: no adivina
  assert.equal(staffParaCuenta(cuenta, [s(6, "A", "2615082373", null), s(7, "B", "15-6150-82373", null)]), null);
  assert.equal(staffParaCuenta(cuenta, [s(8, "Nicolás", "", null)]), null);
  assert.equal(staffParaCuenta(cuenta, []), null);
});

test("servicio: staffDeUsuario valida el body y el id, y traduce el repositorio", async () => {
  const calls: Array<[number, boolean]> = [];
  let next: any = { accion: "creado", staffId: 31 };
  const svc = GestionService(
    fakeRepo({
      setStaffDeUsuario: async (id, v) => {
        calls.push([id, v]);
        return next;
      },
    }),
    () => NOW,
  );
  assert.deepEqual(await svc.staffDeUsuario("3785", { esStaff: true }), { usuarioId: 3785, esStaff: true, staffId: 31, accion: "creado" });
  next = { accion: "desactivado", staffId: null };
  assert.deepEqual(await svc.staffDeUsuario("3785", { esStaff: false }), { usuarioId: 3785, esStaff: false, staffId: null, accion: "desactivado" });
  for (const body of [{}, { esStaff: "true" }, { esStaff: 1 }, null]) {
    await assert.rejects(svc.staffDeUsuario("3785", body), (e: any) => e.code === "UC-GES-001" && e.status === 400);
  }
  await assert.rejects(svc.staffDeUsuario("abc", { esStaff: true }), (e: any) => e.status === 404);
  next = "usuario-no-existe";
  await assert.rejects(svc.staffDeUsuario("5", { esStaff: true }), (e: any) => e.code === "UC-GES-404");
  assert.deepEqual(calls, [[3785, true], [3785, false], [5, true]]);
});
