/**
 * Verifica la importación de empresas, pasantes, pasantías y publicaciones (solo lectura):
 * - conteos: filas del export vs filas importadas (legacyId) en Postgres;
 * - adjuntos: cada archivo que tenía gestión está en la fila importada y se descarga por la API
 *   real con un enlace firmado (mismo camino que el panel), con el mismo sha256 que el original;
 * - seguridad: sin token el enlace da 401, y una firma alterada da 403.
 *
 * Correr en el VPS, desde la carpeta de la API, con el build ya compilado y la API levantada:
 *   NODE_ENV=production node scripts/gestion-verificar-e3.mjs /root/gestion-e3.json \
 *     --archivos=/root/gestion-uploads --api=http://127.0.0.1:3002/api/v1
 * Sale con código 1 si algo no coincide. No imprime datos personales (solo ids y conteos).
 */
import crypto from "crypto";
import fs from "fs";
import http from "http";
import https from "https";
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);
const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const archivosDir = opt("archivos") ? path.resolve(opt("archivos")) : null;
const api = (opt("api") ?? "http://127.0.0.1:3002/api/v1").replace(/\/$/, "");

if (!files.length) {
  console.error("Uso: node scripts/gestion-verificar-e3.mjs <export.json> [--archivos=<carpeta>] [--api=<url>]");
  process.exit(1);
}
const data = {};
for (const f of files) Object.assign(data, JSON.parse(fs.readFileSync(f, "utf8")));

const { sequelize } = await fromBuild("server/DbConnection.js");
sequelize.options.logging = false;
const { default: configs } = await fromBuild("configs.js");
const { GestionE3Service } = await fromBuild("modules/gestion/core/e3Service.js");
const { GestionE3Repository } = await fromBuild("modules/gestion/infrastructure/e3Repository.js");
const { GestionArchivosDisco } = await fromBuild("modules/gestion/infrastructure/gestionArchivos.js");
const { ARCHIVO_CONFIG } = await fromBuild("modules/gestion/core/domain/archivos.js");

const service = GestionE3Service(GestionE3Repository(), GestionArchivosDisco(), { secret: String(configs.secret_key ?? "") });
/** GET simple (Node 16 no tiene fetch). */
const get = (url) =>
  new Promise((resolve, reject) => {
    (url.startsWith("https:") ? https : http)
      .get(url, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      })
      .on("error", reject);
  });
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
let fallas = 0;
const fail = (msg) => {
  fallas++;
  console.log("  ✗", msg);
};

const TABLAS = {
  empresas: { tabla: "GestionEmpresas", archivos: [["logo", "logo_ruta"], ["contrato", "contrato_ruta"]] },
  pasantes: { tabla: "GestionPasantes", archivos: [["cv", "cv_ruta"]] },
  pasantias: { tabla: "GestionPasantias", archivos: [] },
  publicaciones: { tabla: "GestionPublicaciones", archivos: [["flyer", "flyer_ruta"]] },
};

try {
  let archivosOk = 0;
  for (const [key, cfg] of Object.entries(TABLAS)) {
    if (!Array.isArray(data[key])) continue;
    const [rows] = await sequelize.query(`SELECT id, "legacyId" FROM "${cfg.tabla}" WHERE "legacyId" IS NOT NULL`);
    const map = new Map(rows.map((r) => [Number(r.legacyId), Number(r.id)]));
    const faltan = data[key].filter((r) => !map.has(Number(r.id)));
    console.log(`${key}: gestión ${data[key].length} · importadas ${map.size}${faltan.length ? ` · faltan ${faltan.map((r) => "#" + r.id).join(", ")}` : ""}`);
    if (faltan.length || map.size !== data[key].length) fail(`${key}: los conteos no coinciden`);

    for (const r of data[key]) {
      for (const [tipo, col] of cfg.archivos) {
        if (!r[col]) continue;
        const id = map.get(Number(r.id));
        const quien = `${key} #${r.id} (${tipo})`;
        if (!id) continue;
        let enlace;
        try {
          enlace = await service.enlace(tipo, id);
        } catch (e) {
          fail(`${quien}: no tiene el archivo importado (${e.message})`);
          continue;
        }
        const res = await get(api + enlace.url);
        const buf = res.body;
        if (res.status !== 200) {
          fail(`${quien}: la API respondió ${res.status}`);
          continue;
        }
        if (!/sandbox/.test(res.headers["content-security-policy"] ?? "") || res.headers["x-content-type-options"] !== "nosniff") {
          fail(`${quien}: faltan las cabeceras de seguridad`);
        }
        if (archivosDir) {
          const origen = path.join(archivosDir, ARCHIVO_CONFIG[tipo].carpeta, path.basename(String(r[col])));
          if (!fs.existsSync(origen)) fail(`${quien}: no está en la copia de uploads`);
          else if (sha(fs.readFileSync(origen)) !== sha(buf)) fail(`${quien}: el contenido descargado no coincide con el original`);
          else archivosOk++;
        } else archivosOk++;
        // Firma alterada → 403.
        const malo = enlace.url.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
        const r403 = await get(api + malo);
        if (r403.status !== 403) fail(`${quien}: una firma alterada respondió ${r403.status}`);
      }
    }
  }
  const sinToken = await get(`${api}/gestion/empresas`);
  if (sinToken.status !== 401) fail(`GET /gestion/empresas sin token respondió ${sinToken.status}`);
  const enlaceSinToken = await get(`${api}/gestion/archivos/cv/1/enlace`);
  if (enlaceSinToken.status !== 401) fail(`GET /gestion/archivos/…/enlace sin token respondió ${enlaceSinToken.status}`);
  console.log(`Adjuntos descargados por la API y verificados: ${archivosOk}`);
  console.log(fallas ? `== ${fallas} problema(s) ==` : "== Todo coincide ==");
  process.exitCode = fallas ? 1 : 0;
} catch (e) {
  console.error("Falló la verificación:", e?.message ?? e);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
