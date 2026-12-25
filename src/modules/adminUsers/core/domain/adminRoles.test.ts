import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { normalizeAdminRole, toAuthRole } from "./adminRoles.js";
import {
  PERMISSIONS,
  PERMISSION_KEYS,
  PRESETS,
  effectivePermissions,
  parseStoredPermissions,
  presetMatching,
  serializePermissions,
} from "./permissions.js";

test("normalizeAdminRole: solo los cuatro roles; lo desconocido nunca es Admin", () => {
  assert.equal(normalizeAdminRole("admin"), "Admin");
  assert.equal(normalizeAdminRole("EDITOR"), "Editor");
  assert.equal(normalizeAdminRole("gestionadmin"), "GestionAdmin");
  assert.equal(normalizeAdminRole(" Gestion "), "Gestion");
  for (const v of ["", "superadmin", "gestion_admin", "administrador", null, undefined, 1, {}, ["admin"]]) {
    assert.equal(normalizeAdminRole(v as any), null, `valor ${JSON.stringify(v)}`);
  }
  assert.equal(toAuthRole("Root"), "");
  assert.equal(toAuthRole("GestionAdmin"), "gestionadmin");
  assert.equal(normalizeAdminRole("UCDAY"), "UcDay");
  assert.equal(toAuthRole("UcDay"), "ucday");
});

test("permisos: claves únicas; las plantillas usan claves que existen; la migración usa las mismas plantillas", () => {
  assert.equal(new Set(PERMISSION_KEYS).size, PERMISSION_KEYS.length);
  for (const p of PERMISSIONS) assert.match(p.key, /^[a-z0-9-]+$/, p.key);
  for (const [name, keys] of Object.entries(PRESETS)) {
    for (const k of keys) assert.ok(PERMISSION_KEYS.includes(k), `${name}: ${k}`);
    assert.ok(!keys.includes("admins") || name === "GestionAdmin", `${name} no administra cuentas`);
  }
  const require = createRequire(import.meta.url);
  const mig = require("../../../../../migrations/20261225130000-admin-users-permisos.cjs");
  for (const [name, keys] of Object.entries(PRESETS)) {
    assert.equal(serializePermissions(mig.PRESETS[name]), serializePermissions(keys), name);
  }
  assert.deepEqual(Object.keys(mig.PRESETS).sort(), Object.keys(PRESETS).sort());
  assert.equal(mig.permisosPara("Admin", true), "");
  assert.equal(mig.permisosPara("Gestion", true).split(",").includes("ucday"), true);
  assert.equal(mig.permisosPara("Inventado", false), "");
});

test("permisos guardados: lo desconocido se ignora; NULL = plantilla del rol (+ accesoUcday); con lista, accesoUcday no suma", () => {
  assert.equal(parseStoredPermissions(null), null);
  assert.deepEqual(parseStoredPermissions(""), []);
  assert.deepEqual(parseStoredPermissions("ucday, comercios,admin,*,__proto__,comercios"), ["comercios", "ucday"]);
  assert.deepEqual(parseStoredPermissions(5 as any), []);
  assert.deepEqual(effectivePermissions({ rol: "UcDay", permisos: null }), ["ucday"]);
  assert.deepEqual(effectivePermissions({ rol: "Editor", permisos: "" }), []);
  assert.deepEqual(effectivePermissions({ rol: "Editor", permisos: "", accesoUcday: true }), []);
  assert.deepEqual(effectivePermissions({ rol: "UcDay", permisos: null, accesoUcday: true }), ["ucday"]);
  assert.ok(effectivePermissions({ rol: "Gestion", permisos: null, accesoUcday: true }).includes("ucday"));
  assert.deepEqual(effectivePermissions({ rol: "Inventado", permisos: null }), []);
  assert.deepEqual(effectivePermissions({ rol: "Admin", permisos: null }), [], "Admin no usa la lista (tiene todo por el rol)");
  assert.equal(presetMatching([...PRESETS.Gestion].reverse()), "Gestion");
  assert.equal(presetMatching(["ucday", "comercios"]), null);
});

test("fusión de cuentas repetidas: unión de permisos, usuario de gestión, ids viejos; nunca Admin", async () => {
  const { planFusion, posiblesRepetidas } = await import("./fusionCuentas.js");
  const fila = (o: any) => ({ username: null, status: true, permisos: null, accesoUcday: false, gestionLegacyId: null, ucdayLegacyId: null, ...o });
  const keep = fila({ id: 47, name: "Gisela Gamboa", email: "gisela@underc0de.org", rol: "UcDay", permisos: "ucday", ucdayLegacyId: 4 });
  const rem = fila({ id: 27, name: "Gisela Gamboa", email: "gisela@gestion.underc0de.invalid", username: "gisela", rol: "Gestion", permisos: null, gestionLegacyId: 3 });
  const p = planFusion(keep, rem, () => false);
  assert.equal(p.permisos, serializePermissions([...PRESETS.Gestion, "ucday"]));
  assert.equal(p.accesoUcday, true);
  assert.equal(p.username, "gisela");
  assert.deepEqual([p.gestionLegacyId, p.ucdayLegacyId], [3, null]);
  assert.equal(p.password, "keep");
  const tomado = planFusion(keep, rem, () => true);
  assert.equal(tomado.username, null);
  assert.equal(tomado.avisos.length, 1);
  // Cira: Editor + UcDay (ids viejos: el de Underc0de Day pasa a la cuenta que queda).
  const c = planFusion(
    fila({ id: 9, name: "Cira Marcos", email: "cira@underc0de.org", rol: "Editor", permisos: serializePermissions(PRESETS.Editor) }),
    fila({ id: 48, name: "Cira Marcos", email: "cira@underc0de.or", rol: "UcDay", permisos: "ucday", ucdayLegacyId: 7 }),
    () => false,
  );
  assert.equal(c.permisos, serializePermissions([...PRESETS.Editor, "ucday"]));
  assert.deepEqual([c.username, c.ucdayLegacyId], [null, 7]);
  assert.throws(() => planFusion(fila({ id: 1, name: "A", email: "a@x", rol: "Admin" }), rem, () => false));
  assert.throws(() => planFusion(keep, keep, () => false));
  assert.deepEqual(
    posiblesRepetidas([
      { id: 1, name: "Sabrina  López", email: "a@x.com" },
      { id: 2, name: "sabrina lopez", email: "b@y.com" },
      { id: 3, name: "Otra", email: "b@z.com" },
      { id: 4, name: "Nadie", email: "nadie@x.com" },
    ]),
    [[1, 2, 3]],
  );
});

test("permisos delicados: solo los da un Admin aunque el que administra los tenga", async () => {
  const { grantablePermissions, requestedAccess } = await import("./adminActor.js");
  const { ADMIN_ONLY_GRANTS } = await import("./permissions.js");
  const todo = ["comercios", "admins", ...ADMIN_ONLY_GRANTS];
  const actor = { id: "5", role: "editor", permisos: todo };
  assert.deepEqual(grantablePermissions(actor), ["comercios"]);
  for (const k of ADMIN_ONLY_GRANTS) {
    assert.throws(() => requestedAccess(actor, { permisos: ["comercios", k] }, { rol: "Editor", permisos: "comercios" }), /No podés/);
    // Tampoco sacarlo.
    assert.throws(() => requestedAccess(actor, { permisos: ["comercios"] }, { rol: "Editor", permisos: `comercios,${k}` }), /No podés/);
  }
  // Admin sí.
  assert.ok(requestedAccess({ id: "1", role: "admin" }, { permisos: ["feed", "mails"] }, { rol: "Editor", permisos: "comercios" }));
});
