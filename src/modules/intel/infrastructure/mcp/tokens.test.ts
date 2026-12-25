import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import configs from "../../../../configs.js";
import { creadorVigente, esVerdadero, generarToken, hashToken, NOMBRE_TOKEN_RE, TOKEN_RE, tokenPermisos, tokenVigente, huellaPassword, type TokenFila } from "./tokens.js";
import { tiene } from "./permisos.js";
import { tokenDelPedido } from "./McpRoutes.js";

const base: TokenFila = {
  id: 1,
  nombre: "claude-code",
  prefijo: "u0i_12345678",
  permite_escritura: true,
  creado_por: "admin",
  creado_por_admin_id: 7,
  creado_en: new Date(),
  ultimo_uso: null,
  revocado_en: null,
  admin_id: 7,
  admin_status: true,
  admin_rol: "Admin",
};

test("token nuevo: u0i_ + 48 hex, prefijo de 12 y hash SHA-256 hex", () => {
  const a = generarToken();
  const b = generarToken();
  assert.match(a, /^u0i_[0-9a-f]{48}$/);
  assert.notEqual(a, b);
  assert.ok(TOKEN_RE.test(a));
  assert.equal(a.slice(0, 12).length, 12);
  assert.equal(hashToken(a), createHash("sha256").update(a).digest("hex"));
  assert.equal(tokenDelPedido(`Bearer ${a}`, undefined), a);
  assert.equal(tokenDelPedido("", a), a);
  assert.equal(tokenDelPedido(`bearer ${a}`, undefined), null);
  assert.equal(tokenDelPedido("Bearer u0i_corto", undefined), null);
  assert.equal(tokenDelPedido(`Bearer ${a}; x`, undefined), null);
});

test("nombre del token: 3 a 40 caracteres, letras, números, punto y guiones", () => {
  for (const ok of ["abc", "claude-code", "Agente_1.prod", "a".repeat(40)]) assert.ok(NOMBRE_TOKEN_RE.test(ok), ok);
  for (const mal of ["ab", "-abc", ".abc", "a b c", "a".repeat(41), "ñandú", "abc\n"]) assert.ok(!NOMBRE_TOKEN_RE.test(mal), mal);
});

test("el token deja de valer si su cuenta no existe o está inactiva; los permisos no lo invalidan", () => {
  assert.equal(tokenVigente(base), true);
  // Cualquier cuenta activa: el token actúa con sus permisos (aunque no tenga ninguno).
  for (const admin_rol of ["GestionAdmin", "Editor", "Gestion", "UcDay"]) assert.equal(tokenVigente({ ...base, admin_rol }), true, admin_rol);
  assert.equal(tokenVigente({ ...base, admin_rol: "Editor", admin_permisos: "" }), true);
  assert.equal(tokenVigente({ ...base, admin_status: false }), false);
  assert.equal(creadorVigente({ ...base, admin_status: "f" as any }), false);
  assert.equal(creadorVigente({ ...base, admin_status: null }), false);
  assert.equal(tokenVigente({ ...base, admin_id: null, admin_status: null, admin_rol: null }), false);
  assert.equal(tokenVigente({ ...base, revocado_en: new Date() }), false);
  assert.equal(tokenVigente(null), false);
  // Sin cuenta asociada (importados sin dueño en el panel): no valen.
  assert.equal(tokenVigente({ ...base, creado_por_admin_id: null, admin_id: null, admin_status: null, admin_rol: null }), false);
  // Rol que el panel no reconoce: tampoco (igual que el login del panel).
  assert.equal(tokenVigente({ ...base, admin_rol: "Raro" }), false);
  assert.equal(tokenVigente({ ...base, admin_rol: null }), false);
  // La contraseña cambió desde que se creó: no vale.
  assert.equal(tokenVigente({ ...base, pw_vigente: false }), false);
  assert.equal(tokenVigente({ ...base, pw_vigente: true }), true);
});

test("huella de la contraseña: estable, distinta por hash y nunca el hash", () => {
  const antes = configs.secret_key;
  (configs as any).secret_key = "secreto-de-prueba";
  const h1 = "$2b$10$" + "a".repeat(53);
  const h2 = "$2b$10$" + "b".repeat(53);
  const a = huellaPassword(h1);
  assert.ok(a && /^[0-9a-f]{32}$/.test(a));
  assert.equal(huellaPassword(h1), a);
  assert.notEqual(huellaPassword(h2), a);
  assert.ok(!a!.includes("aaaa"));
  assert.equal(huellaPassword(null), null);
  (configs as any).secret_key = undefined;
  assert.equal(huellaPassword(h1), null, "sin secreto no hay huella (no se crea el token)");
  (configs as any).secret_key = antes;
});

test("permisos del token = los de su cuenta hoy (Admin todo; el resto su lista o su plantilla)", () => {
  const admin = tokenPermisos(base);
  assert.equal(admin.admin, true);
  assert.equal(tiene(admin, "usuarios"), true);
  assert.equal(tiene(admin, "solo-admin"), true);
  const gestion = tokenPermisos({ admin_rol: "Gestion", admin_permisos: null });
  assert.equal(tiene(gestion, "gestion-staff"), true);
  assert.equal(tiene(gestion, "usuarios"), false);
  assert.equal(tiene(gestion, "intel-temas"), false);
  assert.equal(tiene(gestion, "solo-admin"), false);
  const propia = tokenPermisos({ admin_rol: "GestionAdmin", admin_permisos: "ucday,intel-seo,inventado" });
  assert.deepEqual([...propia.claves], ["ucday", "intel-seo"]);
  assert.equal(tiene(tokenPermisos({ admin_rol: "Editor", admin_permisos: null, admin_acceso_ucday: true }), "ucday"), true);
  // Como en el panel: el rol se normaliza; uno desconocido no tiene nada aunque tenga lista.
  assert.equal(tokenPermisos({ admin_rol: "admin", admin_permisos: "" }).admin, true);
  assert.equal(tokenPermisos({ admin_rol: "Raro", admin_permisos: "usuarios" }).claves.size, 0);
  assert.equal(tokenPermisos({ admin_rol: null, admin_permisos: "usuarios" }).claves.size, 0);
});

test("booleanos de la base", () => {
  for (const v of [true, 1, "1", "t", "true"]) assert.equal(esVerdadero(v), true);
  for (const v of [false, 0, "0", "f", null, undefined, "yes"]) assert.equal(esVerdadero(v), false);
});
