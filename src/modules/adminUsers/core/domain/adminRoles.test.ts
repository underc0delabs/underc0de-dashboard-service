import assert from "node:assert/strict";
import test from "node:test";
import {
  canManageRole,
  isGestionOnlyRole,
  manageableRoles,
  normalizeAdminRole,
  toAuthRole,
} from "./adminRoles.js";
import { isPathAllowedForGestionRole } from "../../../../middlewares/gestionConfinement.js";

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

test("quién administra qué rol", () => {
  assert.deepEqual([...manageableRoles("admin")].sort(), ["Admin", "Editor", "Gestion", "GestionAdmin", "UcDay"]);
  assert.deepEqual([...manageableRoles("gestionadmin")].sort(), ["Gestion", "GestionAdmin"]);
  assert.deepEqual([...manageableRoles("editor")], []);
  assert.deepEqual([...manageableRoles("gestion")], []);
  assert.equal(canManageRole("gestionadmin", "Admin"), false);
  assert.equal(canManageRole("gestionadmin", "Editor"), false);
  assert.equal(canManageRole("gestionadmin", "Gestion"), true);
  assert.equal(canManageRole("admin", "inventado"), false);
  assert.equal(isGestionOnlyRole("gestion"), true);
  assert.equal(isGestionOnlyRole("gestionadmin"), true);
  assert.equal(isGestionOnlyRole("admin"), false);
  assert.equal(isGestionOnlyRole("editor"), false);
});

test("rutas permitidas para los roles de gestión (lista cerrada)", () => {
  for (const p of [
    "/api/v1/gestion",
    "/api/v1/gestion/staff",
    "/api/v1/gestion/areas/3",
    "/api/v1/admin-users",
    "/api/v1/admin-users/",
    "/api/v1/admin-users/12",
  ]) {
    assert.equal(isPathAllowedForGestionRole(p), true, p);
  }
  for (const p of [
    "/api/v1/users",
    "/api/v1/admin-users/users-metrics",
    "/api/v1/admin-users/12/x",
    "/api/v1/gestionx",
    "/api/v1/notifications",
    "/api/v1/admin/dashboard/stats",
    "/api/v1/cron/mercadopago-sync",
    "/api/v1/feed/admin/reports",
    "/API/V1/gestion/staff",
    "/api/v1/Admin-Users/users-metrics",
    "/gestion/staff",
    "/api/v2/gestion/staff",
    "",
  ]) {
    assert.equal(isPathAllowedForGestionRole(p), false, p);
  }
});

test("Underc0de Day: rol UcDay confinado; accesoUcday suma acceso a otros roles", async () => {
  const { hasUcdayAccess, isConfinedRole, isUcdayOnlyRole } = await import("./adminRoles.js");
  const { isPathAllowedForUcdayRole } = await import("../../../../middlewares/gestionConfinement.js");
  assert.equal(isUcdayOnlyRole("ucday"), true);
  assert.equal(isConfinedRole("ucday"), true);
  assert.equal(isConfinedRole("gestion"), true);
  assert.equal(isConfinedRole("editor"), false);
  assert.equal(hasUcdayAccess("admin", false), true);
  assert.equal(hasUcdayAccess("ucday", false), true);
  assert.equal(hasUcdayAccess("editor", false), false);
  assert.equal(hasUcdayAccess("editor", true), true);
  assert.equal(hasUcdayAccess("gestion", true), true);
  assert.equal(hasUcdayAccess("", true), false, "rol desconocido nunca");
  assert.equal(hasUcdayAccess("editor", "true"), false, "solo booleano real");
  for (const p of ["/api/v1/ucday", "/api/v1/ucday/ediciones", "/api/v1/admin-users/7"]) assert.equal(isPathAllowedForUcdayRole(p), true, p);
  for (const p of ["/api/v1/admin-users", "/api/v1/gestion/staff", "/api/v1/users", "/api/v1/ucdayx", "/API/V1/ucday", "/api/v1/admin-users/users-metrics"])
    assert.equal(isPathAllowedForUcdayRole(p), false, p);
  assert.equal(canManageRole("gestionadmin", "UcDay"), false);
  assert.equal(canManageRole("admin", "UcDay"), true);
});
