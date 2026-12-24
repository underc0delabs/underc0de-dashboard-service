import assert from "node:assert/strict";
import test from "node:test";
import { ENTIDADES } from "./domain/entidades.js";
import { convertirFila, fechaHoraAr, fechaLegacy, logoLegacy, planUsuariosUd, type ExistingAdminUd } from "./legacyImport.js";

const HASH = "$2y$10$" + "a".repeat(53);
const u = (id: number, email: string, activo = 1) => ({ id, nombre: `U${id}`, email, password_hash: HASH, activo });
const adm = (id: number, email: string, rol: string, extra: Partial<ExistingAdminUd> = {}): ExistingAdminUd => ({
  id,
  email,
  rol,
  status: true,
  accesoUcday: false,
  ucdayLegacyId: null,
  ...extra,
});

test("usuarios: alta UcDay con el mismo hash, vínculo por email sin tocar rol ni contraseña", () => {
  const plan = planUsuariosUd(
    [u(1, "Nuevo@x.com"), u(2, "admin@x.com"), u(3, "editor@x.com"), u(4, "malo"), u(5, "inactivo@x.com", 0), u(6, "nuevo@x.com")],
    [adm(10, "ADMIN@x.com", "Admin"), adm(11, "editor@x.com", "Gestion")],
  );
  assert.equal(plan[0].kind, "create");
  assert.equal((plan[0] as any).email, "nuevo@x.com");
  assert.equal((plan[0] as any).passwordHash, "$2b$10$" + "a".repeat(53));
  assert.deepEqual((plan[1] as any).changes, { ucdayLegacyId: 2 }, "Admin: solo el vínculo");
  assert.deepEqual((plan[2] as any).changes, { ucdayLegacyId: 3, accesoUcday: true }, "otro rol: gana accesoUcday");
  assert.equal(plan[2].kind === "update" && plan[2].merged, true);
  assert.equal(plan[3].kind, "skip");
  assert.equal(plan[4].kind === "create" && plan[4].status, false);
  assert.equal(plan[5].kind, "skip", "email repetido");
});

test("usuarios: re-ejecución — desactiva y sincroniza contraseña solo en cuentas UcDay", () => {
  const existing = [
    adm(20, "a@x.com", "UcDay", { ucdayLegacyId: 1 }),
    adm(21, "b@x.com", "Editor", { ucdayLegacyId: 2, accesoUcday: true }),
  ];
  const plan = planUsuariosUd([u(1, "a@x.com", 0), u(2, "b@x.com", 0)], existing, { syncPasswords: true });
  assert.deepEqual((plan[0] as any).changes, { status: false, password: "$2b$10$" + "a".repeat(53) });
  assert.deepEqual((plan[1] as any).changes, {}, "una cuenta de otro rol no se toca");
  // Sin syncPasswords no se copia la contraseña; una cuenta ya inactiva no se reactiva.
  const plan2 = planUsuariosUd([u(1, "a@x.com", 1)], [adm(20, "a@x.com", "UcDay", { ucdayLegacyId: 1, status: false })]);
  assert.deepEqual((plan2[0] as any).changes, {});
  // Un email ya vinculado a otro usuario viejo no se reutiliza.
  const plan3 = planUsuariosUd([u(9, "a@x.com")], [adm(20, "a@x.com", "UcDay", { ucdayLegacyId: 1 })]);
  assert.equal(plan3[0].kind, "skip");
  // Hash que no es bcrypt → no se crea la cuenta.
  assert.equal(planUsuariosUd([{ ...u(7, "c@x.com"), password_hash: "md5" }], [])[0].kind, "skip");
});

test("fechas del sistema viejo", () => {
  assert.equal(fechaHoraAr("2026-11-16 10:10:23"), "2026-11-16T13:10:23.000Z");
  assert.equal(fechaHoraAr(""), null);
  assert.equal(fechaLegacy("0000-00-00"), null);
  assert.equal(fechaLegacy("2026-09-12"), "2026-09-12");
  assert.equal(fechaLegacy("2026-02-30"), null);
});

test("convertirFila: tolerante, con avisos; enum vacío → default; FK fuera", () => {
  const r = convertirFila(ENTIDADES.empresas, {
    id: 1,
    nombre: "Acme",
    estado_confirmacion: "",
    es_polo_tic: "1",
    quiere_ser_sponsor: 0,
    fecha_pago: "0000-00-00",
    area_id: 4,
    telefono: "1".repeat(70),
  });
  assert.equal(r.columnas.estado_confirmacion, "Esperando respuesta");
  assert.equal(r.columnas.es_polo_tic, true);
  assert.equal(r.columnas.quiere_ser_sponsor, false);
  assert.equal(r.columnas.fecha_pago, null);
  assert.ok(!("area_id" in r.columnas));
  assert.equal(String(r.columnas.telefono).length, 60);
  assert.equal(r.avisos.length, 1);
  const i = convertirFila(ENTIDADES.ingresos, { monto: "1500.50", monto_usd: "0.00", estado_pago: "Raro" });
  assert.equal(i.columnas.monto, 1500.5);
  assert.equal(i.columnas.estado_pago, "Deuda");
  assert.equal(i.avisos.length, 1);
  assert.equal(convertirFila(ENTIDADES.staff, { nombre: "" }).columnas.nombre, "(sin dato)");
});

test("logoLegacy: solo uploads/logos/<nombre seguro>", () => {
  assert.equal(logoLegacy("uploads/logos/logo_abc.123.png"), "logo_abc.123.png");
  assert.equal(logoLegacy("uploads/logos/../config.php"), null);
  assert.equal(logoLegacy("/etc/passwd"), null);
  assert.equal(logoLegacy("uploads/logos/.htaccess"), null);
  assert.equal(logoLegacy(null), null);
});
