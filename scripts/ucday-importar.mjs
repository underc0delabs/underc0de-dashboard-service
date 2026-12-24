/**
 * Importa el backoffice de Underc0de Day (underc0deday.com/backoffice, MySQL ucday_sistema) a
 * underc0de.net: cuentas (rol UcDay o accesoUcday), la edición 2026 con todos sus módulos y la
 * cotización del dólar. Re-ejecutable: se corre ahora y otra vez en el corte final.
 * Reglas: src/modules/ucday/core/legacyImport.ts e infrastructure/legacyImporter.ts.
 *
 * Entrada: el JSON de scripts/ucday-exportar.php (tiene hashes de contraseñas y datos personales:
 * no se versiona, permisos 600, se borra al terminar). Tareas y base de conocimiento: importador de E2.
 *
 * Logos: --archivos=<carpeta uploads del viejo> (con la subcarpeta logos). Se copian a
 * UCDAY_FILES_DIR (por defecto storage/ucday, fuera de public/). Sin --archivos no se tocan.
 *
 * Por defecto NO escribe: hace todo en una transacción y la deshace (muestra los conteos).
 * No manda emails ni notificaciones. Nunca imprime hashes ni emails.
 *
 * Correr en el VPS, desde la carpeta de la API, con el build nuevo ya compilado:
 *   NODE_ENV=production node scripts/ucday-importar.mjs /root/ucday-export.json                 # simulación
 *   NODE_ENV=production node scripts/ucday-importar.mjs /root/ucday-export.json --apply \
 *     --archivos=/home/ucday/public_html/backoffice/uploads --evento=<uuid del evento en la app>
 *   ... --sync-passwords   # copia de nuevo las contraseñas del viejo (solo cuentas UcDay)
 *   ... --nombre="Underc0de Day 2026" --anio=2026   # nombre/año de la edición (si se crea)
 */
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const args = process.argv.slice(2);
const opt = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
};
const file = args.find((a) => !a.startsWith("--"));
const archivosDir = opt("archivos") ? path.resolve(opt("archivos")) : null;
const apply = args.includes("--apply");
const syncPasswords = args.includes("--sync-passwords");
const eventId = opt("evento");
const anio = opt("anio") ? Number(opt("anio")) : undefined;

if (!file) {
  console.error("Uso: node scripts/ucday-importar.mjs <export.json> [--archivos=<uploads>] [--evento=<uuid>] [--nombre=…] [--anio=…] [--apply] [--sync-passwords]");
  process.exit(1);
}
if (eventId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId)) {
  console.error("--evento tiene que ser un UUID.");
  process.exit(1);
}
if (anio !== undefined && !(Number.isInteger(anio) && anio >= 2000 && anio <= 2100)) {
  console.error("--anio no es válido.");
  process.exit(1);
}
if (archivosDir && !fs.existsSync(path.join(archivosDir, "logos"))) {
  console.error(`No existe ${path.join(archivosDir, "logos")}.`);
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(file, "utf8"));
for (const k of ["usuarios", "configuracion", "staff", "niveles_sponsoreo", "tipos_stand", "areas", "area_staff", "empresas", "ingresos", "egresos", "asistentes"]) {
  if (!Array.isArray(data[k])) {
    console.error(`El export no tiene la lista "${k}".`);
    process.exit(1);
  }
}

const { sequelize } = await fromBuild("server/DbConnection.js");
// Nunca loguear SQL: los INSERT llevan hashes de contraseñas.
sequelize.options.logging = false;
const { runUcdayImport } = await fromBuild("modules/ucday/infrastructure/legacyImporter.js");

try {
  const s = await runUcdayImport(data, { apply, syncPasswords, archivosDir, eventId, edicionNombre: opt("nombre") ?? undefined, anio });
  console.log(apply ? "== Importación APLICADA ==" : "== Simulación (no se escribió nada; usá --apply) ==");
  console.log("Edición:", JSON.stringify(s.edicion));
  console.log(`Usuarios (origen ${data.usuarios.length}):`, JSON.stringify(s.users));
  for (const l of s.userDetails) console.log("  -", l);
  console.log("Configuración:", s.config.join(" · ") || "(nada)");
  for (const [k, c] of Object.entries(s.tablas)) console.log(`${k} (origen ${data[k].length}):`, JSON.stringify(c));
  console.log(`Equipo de áreas (origen ${data.area_staff.length}):`, s.equipo);
  console.log(`Logos${archivosDir ? "" : " (sin --archivos: no se tocaron)"}:`, JSON.stringify(s.logos));
  for (const w of s.warnings) console.log("  ! ", w);
  const pendientesE2 = ["tareas_columnas", "tareas", "tarea_comentarios", "tarea_imagenes", "kb_archivos"]
    .filter((k) => Array.isArray(data[k]) && data[k].length)
    .map((k) => `${k} ${data[k].length}`);
  if (pendientesE2.length) console.log("Para el importador de tareas/conocimiento (E2):", pendientesE2.join(", "));
} catch (e) {
  console.error("Falló la importación (no se escribió nada):", e?.message ?? e);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
