import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { IntelError } from "../../core/errores.js";

/**
 * Definiciones de agentes y tareas (archivos .md, los mismos que usa Claude Code):
 * src/modules/intel/agentes/ (copia sin cambios de intel/agentes/ del PHP).
 *
 * `npm run build` (tsc) no copia los .md a build/, así que se leen siempre desde src/: se busca la
 * raíz del repo subiendo desde este archivo hasta el package.json (funciona con tsx desde src/ y
 * con node desde build/; el checkout de producción conserva src/).
 */
const PREFIJO_MCP = "mcp__underc0de-intel__";
const RELATIVO_OK = /^(agents|commands)\/[a-z-]+\.md$|^CLAUDE\.md$/;

let dirCache: string | null = null;

export const agentesDir = (): string => {
  if (dirCache) return dirCache;
  let d = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(path.join(d, "package.json"))) break;
    const padre = path.dirname(d);
    if (padre === d) throw new IntelError("No se encontró la carpeta de definiciones de los agentes.", 500);
    d = padre;
  }
  dirCache = path.join(d, "src", "modules", "intel", "agentes");
  return dirCache;
};

/** Separa el frontmatter YAML simple (clave: valor) del cuerpo y quita el prefijo de las herramientas MCP. */
export const mdFrontmatter = (md: string): [Record<string, string>, string] => {
  const meta: Record<string, string> = {};
  const m = /^---(?:\r\n|\n|\r)([\s\S]*?)(?:\r\n|\n|\r)---(?:\r\n|\n|\r)([\s\S]*)$/.exec(md);
  if (m) {
    for (const linea of m[1].split(/\r\n|\n|\r/)) {
      const kv = /^([a-z-]+):\s*(.*)$/.exec(linea);
      // trim(" \"'") del PHP: solo espacios y comillas.
      if (kv) meta[kv[1]] = kv[2].replace(/^[ "']+|[ "']+$/g, "");
    }
    md = m[2];
  }
  return [meta, md.split(PREFIJO_MCP).join("")];
};

/** Lee una definición. Solo rutas de la lista blanca (agents/x.md, commands/x.md, CLAUDE.md). */
export const mdLeer = (relativo: string, dir: string = agentesDir()): [Record<string, string>, string] => {
  const ruta = path.join(dir, relativo);
  let esArchivo = false;
  if (RELATIVO_OK.test(relativo)) {
    try {
      esArchivo = statSync(ruta).isFile();
    } catch {
      esArchivo = false;
    }
  }
  if (!esArchivo) throw new IntelError(`Falta la definición ${relativo}`, 500);
  return mdFrontmatter(readFileSync(ruta, "utf8"));
};
