import crypto from "crypto";
import fs from "fs";
import path from "path";
import { CARPETA, nombreEnDiscoValido, type UcdayArchivoTipo } from "../core/domain/archivos.js";

/**
 * Carpeta de las imágenes de Underc0de Day (logos y capturas de tareas).
 * FUERA de public/: nada de acá es accesible por URL directa (se sirve con enlace firmado).
 * Se elige con UCDAY_FILES_DIR; por defecto <carpeta de la API>/storage/ucday (en .gitignore).
 * Hay que incluirla en los backups del servidor.
 */
export const ucdayFilesDir = (): string =>
  path.resolve(process.env.UCDAY_FILES_DIR?.trim() || path.join(process.cwd(), "storage", "ucday"));

export interface IUcdayArchivos {
  guardar(tipo: UcdayArchivoTipo, archivo: string, contenido: Buffer): Promise<void>;
  borrar(tipo: UcdayArchivoTipo, archivo: string | null | undefined): Promise<void>;
  /** Ruta real y tamaño, o null si no existe (o no es un archivo nuestro). */
  ubicar(tipo: UcdayArchivoTipo, archivo: string): Promise<{ path: string; size: number } | null>;
  /** Contenido (mismas validaciones que ubicar); error si no existe. */
  leer(tipo: UcdayArchivoTipo, archivo: string): Promise<Buffer>;
}

export const UcdayArchivosDisco = (baseDir: string = ucdayFilesDir()): IUcdayArchivos => {
  const base = path.resolve(baseDir);
  const publicDir = path.resolve(process.cwd(), "public");
  if (base === publicDir || base.startsWith(publicDir + path.sep)) {
    throw new Error("UCDAY_FILES_DIR no puede estar dentro de public/");
  }
  const carpeta = (tipo: UcdayArchivoTipo) => path.join(base, CARPETA[tipo]);
  const rutaDe = (tipo: UcdayArchivoTipo, archivo: string): string | null => {
    if (!nombreEnDiscoValido(tipo, archivo)) return null;
    const dir = carpeta(tipo);
    const full = path.resolve(dir, path.basename(archivo));
    return path.dirname(full) === dir ? full : null;
  };

  return {
    async guardar(tipo, archivo, contenido) {
      const full = rutaDe(tipo, archivo);
      if (!full) throw new Error("Nombre de archivo inválido");
      await fs.promises.mkdir(path.dirname(full), { recursive: true, mode: 0o750 });
      const tmp = path.join(path.dirname(full), `.tmp-${crypto.randomBytes(8).toString("hex")}`);
      try {
        await fs.promises.writeFile(tmp, contenido, { mode: 0o640, flag: "wx" });
        try {
          await fs.promises.link(tmp, full);
        } catch (e: any) {
          // Mismo nombre por contenido (importación): ya está, no se pisa.
          if (e?.code !== "EEXIST") throw e;
        }
      } finally {
        await fs.promises.unlink(tmp).catch(() => undefined);
      }
    },
    async borrar(tipo, archivo) {
      if (!archivo) return;
      const full = rutaDe(tipo, archivo);
      if (full) await fs.promises.unlink(full).catch(() => undefined);
    },
    async leer(tipo, archivo) {
      const f = await this.ubicar(tipo, archivo);
      if (!f) throw new Error("Archivo no encontrado");
      return fs.promises.readFile(f.path);
    },
    async ubicar(tipo, archivo) {
      const full = rutaDe(tipo, archivo);
      if (!full) return null;
      try {
        const st = await fs.promises.lstat(full);
        if (!st.isFile()) return null;
        const realDir = await fs.promises.realpath(carpeta(tipo));
        const real = await fs.promises.realpath(full);
        if (path.dirname(real) !== realDir) return null;
        return { path: real, size: st.size };
      } catch {
        return null;
      }
    },
  };
};
