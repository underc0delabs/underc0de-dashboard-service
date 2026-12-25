/**
 * Ediciones históricas de Underc0de Day (2024, 2025) desde el sitio público underc0deday.com:
 * crea cada edición marcada como "datos parciales" (solo empresas, sin montos) y sus empresas,
 * vinculadas a la misma empresa de otras ediciones cuando la coincidencia es segura.
 * Reglas: src/modules/ucday/core/domain/historico.ts e infrastructure/historicoImporter.ts.
 *
 * Entrada: relevamiento-ucday/datos/historico.json ({ediciones:[{anio, nombre, fecha, fuente,
 * notas, empresas:[{nombre, web, rol, nivel}]}]}). Las marcadas solo_verificacion no se importan.
 *
 * Por defecto NO escribe (simulación en una transacción que se deshace). Re-ejecutable.
 *   NODE_ENV=production node scripts/ucday-importar-historico.mjs /root/historico.json           # simulación + reporte
 *   NODE_ENV=production node scripts/ucday-importar-historico.mjs /root/historico.json --apply
 */
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");
if (!file) {
  console.error("Uso: node scripts/ucday-importar-historico.mjs <historico.json> [--apply]");
  process.exit(1);
}
const st = fs.statSync(file);
if (st.size > 5 * 1024 * 1024) {
  console.error("El archivo es demasiado grande.");
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(file, "utf8"));

const { sequelize } = await fromBuild("server/DbConnection.js");
sequelize.options.logging = false;
const { runHistoricoImport } = await fromBuild("modules/ucday/infrastructure/historicoImporter.js");

try {
  const s = await runHistoricoImport(data, { apply });
  console.log(apply ? "== Importación APLICADA ==" : "== Simulación (no se escribió nada; usá --apply) ==");
  for (const e of s.ediciones) {
    console.log(`\n# ${e.anio}: ${e.accion}${e.id ? ` (edición #${e.id})` : ""}`);
    console.log("  empresas:", JSON.stringify(e.empresas));
    if (e.vinculos.length) console.log("  vinculadas con otro nombre:\n    - " + e.vinculos.join("\n    - "));
    if (e.dudosas.length) console.log("  PARA REVISAR (no se unieron):\n    - " + e.dudosas.join("\n    - "));
    if (e.omitidas.length) console.log("  omitidas:\n    - " + e.omitidas.join("\n    - "));
  }
  for (const w of s.warnings) console.log("  ! ", w);
} catch (e) {
  console.error("Falló la importación:", e?.message || e);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
