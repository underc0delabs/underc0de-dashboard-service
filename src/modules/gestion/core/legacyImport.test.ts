import assert from "node:assert/strict";
import test from "node:test";
import { cleanDate, normalizeName, planUserImport, toBcryptjsHash, type ExistingAdmin } from "./legacyImport.js";

const H = "$2y$10$" + "a".repeat(53);
const u = (id: number, nombre: string, usuario: string, rol = "staff", activo = 1) => ({
  id,
  nombre,
  usuario,
  clave: H,
  rol,
  activo,
});
const admin = (id: number, name: string, extra: Partial<ExistingAdmin> = {}): ExistingAdmin => ({
  id,
  name,
  email: `${id}@x.com`,
  username: null,
  rol: "Admin",
  status: true,
  gestionLegacyId: null,
  ...extra,
});

test("hash de PHP: $2y$ pasa a $2b$ (mismo algoritmo); lo que no es bcrypt se rechaza", () => {
  assert.equal(toBcryptjsHash(H), "$2b$10$" + "a".repeat(53));
  assert.equal(toBcryptjsHash("$2b$12$" + "b".repeat(53)), "$2b$12$" + "b".repeat(53));
  assert.equal(toBcryptjsHash("md5:abc"), null);
  assert.equal(toBcryptjsHash(null), null);
  assert.equal(normalizeName("  Pablo  IBÁÑEZ "), "pablo ibanez");
  assert.equal(cleanDate("0000-00-00"), null);
  assert.equal(cleanDate("1990-05-01"), "1990-05-01");
});

test("primera corrida: fusiona por nombre, crea el resto con el rol de gestión", () => {
  const plan = planUserImport(
    [u(1, "Dinno", "Dinno", "admin"), u(2, "Antonella Vezzoni", "Anto", "admin"), u(3, "Lucas Pages", "Lucas"), u(9, "Inactiva", "ina", "staff", 0)],
    [admin(7, "Dinno"), admin(9, "Cira Marcos", { rol: "Editor" })],
  );
  assert.deepEqual(
    plan.map((a) => [a.kind, (a as any).adminId ?? (a as any).rol ?? null]),
    [
      ["update", 7],
      ["create", "GestionAdmin"],
      ["create", "Gestion"],
      ["create", "Gestion"],
    ],
  );
  const merged = plan[0] as any;
  assert.equal(merged.merged, true);
  assert.deepEqual(merged.changes, { username: "Dinno", gestionLegacyId: 1 });
  assert.equal((plan[3] as any).status, false);
  assert.ok((plan[1] as any).passwordHash.startsWith("$2b$10$"));
});

test("re-ejecución: no duplica; desactiva (nunca reactiva) y no toca rol ni contraseña de cuentas fusionadas", () => {
  const existing = [
    admin(7, "Dinno", { username: "Dinno", gestionLegacyId: 1 }),
    admin(20, "Antonella Vezzoni", { username: "Anto", gestionLegacyId: 2, rol: "GestionAdmin" }),
    admin(21, "Lucas Pages", { username: "Lucas", gestionLegacyId: 3, rol: "Gestion", status: false }),
  ];
  const plan = planUserImport(
    [u(1, "Dinno", "Dinno", "admin", 0), u(2, "Antonella Vezzoni", "Anto", "admin", 0), u(3, "Lucas Pages", "Lucas", "staff", 1)],
    existing,
    { syncPasswords: true },
  );
  assert.deepEqual(plan.map((a) => a.kind), ["update", "update", "update"]);
  assert.deepEqual((plan[0] as any).changes, {}, "Admin fusionado: no se desactiva ni cambia su contraseña");
  assert.equal((plan[1] as any).changes.status, false);
  assert.ok((plan[1] as any).changes.password);
  assert.equal((plan[2] as any).changes.status, undefined, "no se reactiva desde la importación");
});

test("conflictos: usuario tomado por otra cuenta, nombres repetidos, hash raro o usuario inválido → omitido", () => {
  const plan = planUserImport(
    [u(1, "X", "tomado"), u(2, "Repetido", "rep"), { ...u(3, "Nuevo", "nuevo"), clave: "plano" }, u(4, "Mal", "a b")],
    [
      admin(1, "Alguien", { username: "Tomado", gestionLegacyId: 50 }),
      admin(2, "Repetido"),
      admin(3, "Repetido"),
    ],
  );
  assert.deepEqual(plan.map((a) => a.kind), ["skip", "skip", "skip", "skip"]);
});

test("usuario ya existente sin vínculo: se vincula (no se crea otra cuenta)", () => {
  const plan = planUserImport([u(5, "Otro Nombre", "zurdo", "admin")], [admin(10, "Fernando Llanos", { username: "Zurdo" })]);
  assert.equal(plan[0].kind, "update");
  assert.deepEqual((plan[0] as any).changes, { gestionLegacyId: 5 });
});
