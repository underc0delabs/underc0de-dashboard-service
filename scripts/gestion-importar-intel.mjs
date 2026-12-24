/**
 * Importa Underc0de Intelligence (tablas intel_* del MySQL de underc0de.com/gestion) a Postgres.
 * Re-ejecutable: se corre ahora y otra vez en el corte final. Reglas: src/modules/intel/infrastructure/legacyImporter.ts.
 * Va aparte de scripts/gestion-importar.mjs porque necesita que ese ya haya corrido (usuarios → AdminUsers).
 *
 * Entrada: un JSON exportado (solo lectura) con una lista por tabla:
 *   { intel_ejecuciones: [...], intel_recomendaciones: [...], ..., intel_auditoria: [...] }   (intel_cache no)
 * Tiene hashes de tokens MCP e IPs de auditoría: no se versiona, permisos 600 y se borra al terminar.
 *
 * Por defecto NO escribe (transacción que se deshace). No llama a Claude, al foro ni a Google.
 *   NODE_ENV=production node scripts/gestion-importar-intel.mjs /root/intel-export.json            # simulación
 *   NODE_ENV=production node scripts/gestion-importar-intel.mjs /root/intel-export.json --apply    # escribe
 */
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");

if (!file) {
  console.error("Uso: node scripts/gestion-importar-intel.mjs <intel-export.json> [--apply]");
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(file, "utf8"));
for (const [k, v] of Object.entries(data)) {
  if (k.startsWith("intel_") && !Array.isArray(v)) {
    console.error(`"${k}" no es una lista.`);
    process.exit(1);
  }
}

const { sequelize } = await fromBuild("server/DbConnection.js");
// Nunca loguear SQL: lleva hashes de tokens.
sequelize.options.logging = false;
const { runIntelImport } = await fromBuild("modules/intel/infrastructure/legacyImporter.js");

try {
  const s = await runIntelImport(data, { apply });
  console.log(apply ? "== Importación APLICADA ==" : "== Simulación (no se escribió nada; usá --apply) ==");
  for (const [tabla, c] of Object.entries(s.tablas)) console.log(`${tabla}:`, JSON.stringify(c));
  for (const line of s.detalles) console.log("  -", line);
} catch (e) {
  console.error("Falló la importación (no se escribió nada):", e?.message ?? e);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
