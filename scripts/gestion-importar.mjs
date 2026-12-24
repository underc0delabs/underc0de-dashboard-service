/**
 * Importa el sistema de gestión (underc0de.com/gestion, MySQL) al panel: cuentas de acceso,
 * staff, áreas y staff↔área. Re-ejecutable: se corre ahora y otra vez en el corte final.
 * Reglas: src/modules/gestion/core/legacyImport.ts y infrastructure/legacyImporter.ts.
 *
 * Entrada: un JSON exportado (solo lectura) desde el servidor de gestión con
 *   { usuarios: [...], staff: [...], areas: [...], staff_area: [...] }
 * y, opcionales (si no vienen, esa tabla no se toca):
 *   institutos, tipos_donacion, proveedores, speakers, merchandising.
 * También opcionales: empresas, pasantes, pasantias, publicaciones (scripts/gestion-exportar-e3.php)
 * y eventos, evento_staff, evento_merchandising, evento_speakers (scripts/gestion-exportar-e4.php).
 * Se pueden pasar varios JSON: se combinan sus listas.
 * Tiene hashes de contraseñas: no se versiona, se copia con permisos 600 y se borra al terminar.
 *
 * Adjuntos (logos, contratos, CV, flyers): --archivos=<carpeta> con la copia de uploads/ de gestión
 * (subcarpetas cv, logos, contratos, flyers). Se copian a GESTION_FILES_DIR (por defecto
 * storage/gestion, fuera de public/). Sin --archivos, los adjuntos no se tocan.
 *
 * Por defecto NO escribe: hace todo en una transacción y la deshace (muestra los conteos).
 * No manda emails ni notificaciones. Imprime usuarios de gestión e ids, nunca hashes ni emails.
 *
 * Correr en el VPS, desde la carpeta de la API, con el build nuevo ya compilado:
 *   NODE_ENV=production node scripts/gestion-importar.mjs /root/gestion-export.json             # simulación
 *   NODE_ENV=production node scripts/gestion-importar.mjs /root/gestion-export.json --apply     # escribe
 *   ... --apply --sync-passwords   # además copia de nuevo las contraseñas de gestión (cuentas de gestión)
 *   ... /root/gestion-e3.json --archivos=/root/gestion-uploads --apply   # empresas, pasantes… y adjuntos
 *   ... /root/gestion-e4.json --apply   # eventos (entran SIN publicar en la app) y sus asignaciones
 */
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
const file = files[0];
const archivosArg = args.find((a) => a.startsWith("--archivos="));
const archivosDir = archivosArg ? path.resolve(archivosArg.slice("--archivos=".length)) : null;
const apply = args.includes("--apply");
const syncPasswords = args.includes("--sync-passwords");

if (!file) {
  console.error("Uso: node scripts/gestion-importar.mjs <export.json> [otro.json…] [--archivos=<carpeta>] [--apply] [--sync-passwords]");
  process.exit(1);
}
const data = {};
for (const f of files) Object.assign(data, JSON.parse(fs.readFileSync(f, "utf8")));
if (archivosDir && !fs.existsSync(archivosDir)) {
  console.error(`No existe la carpeta de adjuntos ${archivosDir}.`);
  process.exit(1);
}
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
  const s = await runLegacyImport(data, { apply, syncPasswords, archivosDir });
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
  for (const k of ["empresas", "pasantes", "pasantias", "publicaciones"]) {
    if (s.e3[k]) console.log(`${k} (origen ${data[k].length}):`, JSON.stringify(s.e3[k]));
  }
  if (["empresas", "pasantes", "publicaciones"].some((k) => Array.isArray(data[k]))) {
    console.log(`Adjuntos${archivosDir ? "" : " (sin --archivos: no se tocaron)"}:`, JSON.stringify(s.e3.archivos));
  }
  for (const w of s.e3.warnings) console.log("  ! ", w);
  if (s.e4.eventos) {
    console.log(`eventos (origen ${data.eventos.length}):`, JSON.stringify(s.e4.eventos));
    console.log("Asignaciones de eventos:", JSON.stringify(s.e4.vinculos));
  }
  for (const w of s.e4.warnings) console.log("  ! ", w);
} catch (e) {
  console.error("Falló la importación (no se escribió nada):", e?.message ?? e);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
