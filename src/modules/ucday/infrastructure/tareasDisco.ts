import crypto from "crypto";
import fs from "fs";
import path from "path";
import { nombreEnDiscoValido } from "../core/domain/tareaImagenes.js";
import type { ITareasDisco } from "../core/tareasService.js";

/**
 * Imágenes de las tareas: <UCDAY_FILES_DIR o storage/ucday>/tareas, FUERA de public/ (nada es
 * accesible por URL directa; se sirven con enlace firmado). Incluir la carpeta en los backups.
 */
export const ucdayFilesDir = (): string =>
  path.resolve(process.env.UCDAY_FILES_DIR?.trim() || path.join(process.cwd(), "storage", "ucday"));

export const TareasDisco = (baseDir: string = ucdayFilesDir()): ITareasDisco => {
  const base = path.resolve(baseDir);
  const publicDir = path.resolve(process.cwd(), "public");
  if (base === publicDir || base.startsWith(publicDir + path.sep)) {
    throw new Error("UCDAY_FILES_DIR no puede estar dentro de public/");
  }
  const dir = path.join(base, "tareas");

  const rutaDe = (archivo: string): string | null => {
    if (!nombreEnDiscoValido(archivo)) return null;
    const full = path.resolve(dir, path.basename(archivo));
    return path.dirname(full) === dir ? full : null;
  };

  return {
    async guardar(archivo, contenido) {
      const full = rutaDe(archivo);
      if (!full) throw new Error("Nombre de archivo inválido");
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o750 });
      const tmp = path.join(dir, `.tmp-${crypto.randomBytes(8).toString("hex")}`);
      try {
        await fs.promises.writeFile(tmp, contenido, { mode: 0o640, flag: "wx" });
        await fs.promises.link(tmp, full);
      } finally {
        await fs.promises.unlink(tmp).catch(() => undefined);
      }
    },
    async borrar(archivo) {
      const full = archivo ? rutaDe(archivo) : null;
      if (full) await fs.promises.unlink(full).catch(() => undefined);
    },
    async ubicar(archivo) {
      const full = rutaDe(archivo);
      if (!full) return null;
      try {
        const st = await fs.promises.lstat(full);
        if (!st.isFile()) return null;
        const realDir = await fs.promises.realpath(dir);
        const real = await fs.promises.realpath(full);
        if (path.dirname(real) !== realDir) return null;
        return { path: real, size: st.size };
      } catch {
        return null;
      }
    },
  };
};
