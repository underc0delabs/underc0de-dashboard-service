/**
 * Importa el kanban (columnas, tareas, comentarios, imágenes) y la base de conocimiento
 * (documentos y contexto general) del backoffice de Underc0de Day a una edición del panel.
 * Re-ejecutable: se corre ahora y otra vez en el corte final (legacy_id por fila).
 * Reglas: src/modules/ucday/infrastructure/legacyImporterTareas.ts.
 *
 * Entrada: el JSON de scripts/ucday-exportar-e2.php. Correr DESPUÉS de la importación de E1
 * (ediciones y staff), porque el responsable de cada tarea se busca en ucday_staff por legacy_id.
 *
 * Imágenes: --tareas=<carpeta> con la copia de uploads/tareas del backoffice. Se validan por
 * contenido y se copian a UCDAY_FILES_DIR/tareas (por defecto storage/ucday/tareas, fuera de
 * public/). Sin --tareas, las imágenes no se tocan.
 *
 * Edición destino: --edicion=<id>; si no se indica, la única edición importada (legacy_id).
 * Por defecto NO escribe: hace todo en una transacción y la deshace (muestra los conteos).
 *
 * En el VPS, desde la carpeta de la API, con el build nuevo ya compilado:
 *   NODE_ENV=production node scripts/ucday-importar-e2.mjs /root/ucday-e2.json                  # simulación
 *   NODE_ENV=production node scripts/ucday-importar-e2.mjs /root/ucday-e2.json --tareas=/root/ucday-tareas --apply
 */
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const opt = (name) => {
  const a = args.find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
};
const apply = args.includes("--apply");
const tareasDir = opt("tareas") ? path.resolve(opt("tareas")) : null;
const edicionArg = opt("edicion");

if (!file) {
  console.error("Uso: node scripts/ucday-importar-e2.mjs <ucday-e2.json> [--tareas=<carpeta>] [--edicion=<id>] [--apply]");
  process.exit(1);
}
if (tareasDir && !fs.existsSync(tareasDir)) {
  console.error(`No existe la carpeta de imágenes ${tareasDir}.`);
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(file, "utf8"));

const { sequelize } = await fromBuild("server/DbConnection.js");
sequelize.options.logging = false;
const { QueryTypes } = await import("sequelize");
const { importarTareasLegacy } = await fromBuild("modules/ucday/infrastructure/legacyImporterTareas.js");
const { ucdayFilesDir } = await fromBuild("modules/ucday/infrastructure/tareasDisco.js");

const ROLLBACK = new Error("simulación");
try {
  let summary;
  let edicionId;
  await sequelize
    .transaction(async (t) => {
      if (edicionArg) {
        edicionId = Number(edicionArg);
      } else {
        const eds = await sequelize.query("SELECT id FROM ucday_ediciones WHERE legacy_id IS NOT NULL ORDER BY id", {
          type: QueryTypes.SELECT,
          transaction: t,
        });
        if (eds.length !== 1) throw new Error(`Hay ${eds.length} ediciones importadas: indicá --edicion=<id>.`);
        edicionId = Number(eds[0].id);
      }
      const ok = await sequelize.query("SELECT 1 AS x FROM ucday_ediciones WHERE id = :id", {
        type: QueryTypes.SELECT,
        transaction: t,
        replacements: { id: edicionId },
      });
      if (!ok.length) throw new Error(`No existe la edición ${edicionId}.`);
      summary = await importarTareasLegacy(data, edicionId, t, { tareasDir, filesDir: ucdayFilesDir(), apply });
      if (!apply) throw ROLLBACK;
    })
    .catch((e) => {
      if (e !== ROLLBACK) throw e;
    });

  console.log(apply ? "== Importación APLICADA ==" : "== Simulación (no se escribió nada; usá --apply) ==");
  console.log(`Edición destino: ${edicionId}`);
  for (const k of ["tareas_columnas", "tareas", "tarea_comentarios", "tarea_imagenes", "kb_archivos"]) {
    console.log(`Origen ${k}: ${Array.isArray(data[k]) ? data[k].length : "(no viene)"}`);
  }
  console.log("Columnas:", JSON.stringify(summary.columnas ?? null));
  console.log("Tareas:", JSON.stringify(summary.tareas ?? null));
  console.log("Comentarios:", JSON.stringify(summary.comentarios ?? null));
  console.log(`Imágenes${tareasDir ? "" : " (sin --tareas: no se tocaron)"}:`, JSON.stringify(summary.imagenes ?? null));
  console.log("Documentos KB:", JSON.stringify(summary.kbArchivos ?? null));
  console.log("Contexto general KB:", JSON.stringify(summary.kbTexto ?? null));
  if (data.claude_model) console.log(`Modelo del backoffice (CLAUDE_MODEL): ${data.claude_model} → poné UCDAY_CLAUDE_MODELO si querés el mismo.`);
  for (const w of summary.warnings) console.log("  ! ", w);
} catch (e) {
  console.error("Falló la importación:", e && e.message ? e.message : e);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
