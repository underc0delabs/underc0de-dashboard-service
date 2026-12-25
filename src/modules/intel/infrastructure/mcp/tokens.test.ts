import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { INTEL_PAGES } from "../../../adminUsers/core/domain/permissions.js";
import { creadorVigente, esVerdadero, generarToken, hashToken, NOMBRE_TOKEN_RE, TOKEN_RE, tokenVigente, type TokenFila } from "./tokens.js";
import { tokenDelPedido } from "./McpRoutes.js";

const base: TokenFila = {
  id: 1,
  nombre: "claude-code",
  prefijo: "u0i_12345678",
  permite_escritura: true,
  alcances: ["intel"],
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

test("el token deja de valer si la cuenta creadora no existe, está inactiva o perdió el rol", () => {
  assert.equal(tokenVigente(base), true);
  assert.equal(tokenVigente({ ...base, admin_rol: "GestionAdmin" }), true);
  assert.equal(tokenVigente({ ...base, admin_rol: "Editor" }), false);
  assert.equal(tokenVigente({ ...base, admin_rol: "Gestion" }), false);
  assert.equal(tokenVigente({ ...base, admin_rol: "admin" }), false); // el enum guarda "Admin"
  assert.equal(tokenVigente({ ...base, admin_status: false }), false);
  assert.equal(creadorVigente({ ...base, admin_status: "f" as any }), false);
  assert.equal(tokenVigente({ ...base, admin_id: null, admin_status: null, admin_rol: null }), false);
  assert.equal(tokenVigente({ ...base, revocado_en: new Date() }), false);
  assert.equal(tokenVigente(null), false);
  // Con lista de permisos propia: hace falta TODO Intelligence (el rol es solo una etiqueta).
  const intel = INTEL_PAGES.join(",");
  assert.equal(tokenVigente({ ...base, admin_rol: "GestionAdmin", admin_permisos: "" }), false);
  assert.equal(tokenVigente({ ...base, admin_rol: "GestionAdmin", admin_permisos: "intel-configuracion" }), false);
  assert.equal(tokenVigente({ ...base, admin_rol: "Editor", admin_permisos: intel }), true);
  assert.equal(tokenVigente({ ...base, admin_rol: "GestionAdmin", admin_permisos: intel.replace("intel-seo,", "") }), false);
  // Sin cuenta asociada (importados sin dueño en el panel): no valen.
  assert.equal(tokenVigente({ ...base, creado_por_admin_id: null, admin_id: null, admin_status: null, admin_rol: null }), false);
});

test("booleanos de la base", () => {
  for (const v of [true, 1, "1", "t", "true"]) assert.equal(esVerdadero(v), true);
  for (const v of [false, 0, "0", "f", null, undefined, "yes"]) assert.equal(esVerdadero(v), false);
});
