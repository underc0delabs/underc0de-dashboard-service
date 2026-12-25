/**
 * Fusiona las cuentas del panel repetidas (misma persona, una cuenta por rol). Pedido del dueño
 * (2026-12-25): "hay gente repetida, que tiene distintos roles. una persona puede tener más de un rol".
 * Reglas: src/modules/adminUsers/core/domain/fusionCuentas.ts e infrastructure/fusionarCuentas.ts.
 *
 * - Queda la primera cuenta de cada par (su email y su contraseña) con la unión de los permisos.
 * - Si no tiene usuario, se lleva el de la otra (las cuentas de gestión entran por usuario).
 * - Las referencias a la cuenta repetida (claves foráneas y columnas sin FK) pasan a la que queda;
 *   después se borra (o se desactiva si algo la sigue referenciando).
 * - Lista además otras posibles repetidas (mismo nombre o misma parte local del email) sin tocarlas.
 *
 * Por defecto NO escribe (simulación en una transacción que se deshace). Re-ejecutable.
 * Hacer un pg_dump antes de --apply. No imprime hashes.
 *
 *   NODE_ENV=production node scripts/admin-users-fusionar.mjs            # simulación
 *   NODE_ENV=production node scripts/admin-users-fusionar.mjs --apply    # escribe
 */
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const apply = process.argv.includes("--apply");

/** Aprobados por el dueño. keep: la cuenta que queda. */
const PARES = [
  { persona: "Cira Marcos", keepId: 9, keepEmail: "cira@underc0de.org", removeId: 48, removeEmail: "cira@underc0de.or" },
  { persona: "Gisela Gamboa", keepId: 47, keepEmail: "gisela@underc0de.org", removeId: 27, removeEmail: "gisela@gestion.underc0de.invalid" },
  { persona: "Marcelo Palacio", keepId: 49, keepEmail: "mpalacio@underc0de.org", removeId: 36, removeEmail: "marcelo@gestion.underc0de.invalid" },
  { persona: "Sabrina Lopez", keepId: 46, keepEmail: "sabrymza@underc0de.org", removeId: 34, removeEmail: "sabrymza@gestion.underc0de.invalid" },
];

const { sequelize } = await fromBuild("server/DbConnection.js");
sequelize.options.logging = false;
const { fusionarCuentas } = await fromBuild("modules/adminUsers/infrastructure/fusionarCuentas.js");

try {
  const { resultados, repetidas } = await fusionarCuentas(sequelize, PARES, { apply });
  console.log(apply ? "== Fusión APLICADA ==" : "== Simulación (no se escribió nada; usá --apply) ==");
  for (const r of resultados) {
    console.log(`- ${r.persona}: #${r.removeId} → #${r.keepId}: ${r.estado}`);
    if (r.rol) console.log(`    rol (etiqueta): ${r.rol}`);
    if (r.permisos !== undefined) console.log(`    permisos: ${r.permisos || "(ninguno)"}`);
    if (r.username !== undefined) console.log(`    usuario: ${r.username ?? "(sin usuario)"}${r.usernameMovido ? " (pasado de la cuenta repetida)" : ""}`);
    if (r.password) console.log(`    contraseña: ${r.password}`);
    if (r.referencias) console.log(`    referencias movidas: ${JSON.stringify(r.referencias)}`);
    for (const a of r.avisos) console.log(`    ! ${a}`);
  }
  console.log("Otras posibles repetidas (no se tocan):");
  if (!repetidas.length) console.log("  (ninguna)");
  for (const g of repetidas) console.log("  -", g.map((c) => `#${c.id} ${c.name} <${c.email}> ${c.rol}`).join("  |  "));
  if (resultados.some((r) => r.estado === "error")) process.exitCode = 2;
} catch (e) {
  console.error("Falló la fusión (no se escribió nada):", e?.message ?? e);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
