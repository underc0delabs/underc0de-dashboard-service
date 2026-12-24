/**
 * Importa el sistema de gestión (underc0de.com/gestion, MySQL) al panel: cuentas de acceso,
 * staff, áreas y staff↔área. Re-ejecutable: se corre ahora y otra vez en el corte final.
 * Reglas: src/modules/gestion/core/legacyImport.ts y infrastructure/legacyImporter.ts.
 *
 * Entrada: un JSON exportado (solo lectura) desde el servidor de gestión con
 *   { usuarios: [...], staff: [...], areas: [...], staff_area: [...] }
 * y, opcionales (si no vienen, esa tabla no se toca):
 *   institutos, tipos_donacion, proveedores, speakers, merchandising.
 * Tiene hashes de contraseñas: no se versiona, se copia con permisos 600 y se borra al terminar.
 *
 * Por defecto NO escribe: hace todo en una transacción y la deshace (muestra los conteos).
 * No manda emails ni notificaciones. Imprime usuarios de gestión e ids, nunca hashes ni emails.
 *
 * Correr en el VPS, desde la carpeta de la API, con el build nuevo ya compilado:
 *   NODE_ENV=production node scripts/gestion-importar.mjs /root/gestion-export.json             # simulación
 *   NODE_ENV=production node scripts/gestion-importar.mjs /root/gestion-export.json --apply     # escribe
 *   ... --apply --sync-passwords   # además copia de nuevo las contraseñas de gestión (cuentas de gestión)
 */
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");
const syncPasswords = args.includes("--sync-passwords");

if (!file) {
  console.error("Uso: node scripts/gestion-importar.mjs <export.json> [--apply] [--sync-passwords]");
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(file, "utf8"));
for (const k of ["usuarios", "staff", "areas", "staff_area"]) {
  if (!Array.isArray(data[k])) {
    console.error(`El export no tiene la lista "${k}".`);
    process.exit(1);
  }
}

const { sequelize } = await fromBuild("server/DbConnection.js");
// Nunca loguear SQL: los INSERT llevan hashes de contraseñas.
sequelize.options.logging = false;
const { runLegacyImport } = await fromBuild("modules/gestion/infrastructure/legacyImporter.js");

try {
  const s = await runLegacyImport(data, { apply, syncPasswords });
  console.log(apply ? "== Importación APLICADA ==" : "== Simulación (no se escribió nada; usá --apply) ==");
  console.log(`Origen: ${data.usuarios.length} usuarios, ${data.staff.length} staff, ${data.areas.length} áreas, ${data.staff_area.length} vínculos`);
  console.log("Usuarios:", JSON.stringify(s.users));
  for (const line of s.userDetails) console.log("  -", line);
  console.log("Staff:", JSON.stringify(s.staff));
  console.log("Áreas:", JSON.stringify(s.areas));
  console.log("Vínculos staff↔área importados:", s.links);
  for (const [k, c] of Object.entries(s.catalogos)) {
    console.log(`${k} (origen ${data[k].length}):`, JSON.stringify(c));
  }
} catch (e) {
  console.error("Falló la importación (no se escribió nada):", e?.message ?? e);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
