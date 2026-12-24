import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ARCHIVO_CONFIG, nombreEnDiscoValido, type ArchivoTipo } from "../core/domain/archivos.js";
import type { IGestionArchivos } from "../core/e3Service.js";

/**
 * Carpeta de los adjuntos de gestión (logos, contratos, CV, flyers).
 * FUERA de public/ (que express sirve como estático): nada de acá es accesible por URL directa.
 * Se elige con GESTION_FILES_DIR; por defecto <carpeta de la API>/storage/gestion (en .gitignore).
 * Hay que incluirla en los backups del servidor (ver docs del deploy).
 */
export const gestionFilesDir = (): string =>
  path.resolve(process.env.GESTION_FILES_DIR?.trim() || path.join(process.cwd(), "storage", "gestion"));

export const GestionArchivosDisco = (baseDir: string = gestionFilesDir()): IGestionArchivos => {
  const base = path.resolve(baseDir);
  const publicDir = path.resolve(process.cwd(), "public");
  if (base === publicDir || base.startsWith(publicDir + path.sep)) {
    // Nunca dentro de la carpeta estática pública.
    throw new Error("GESTION_FILES_DIR no puede estar dentro de public/");
  }

  const carpeta = (tipo: ArchivoTipo) => path.join(base, ARCHIVO_CONFIG[tipo].carpeta);

  /** Ruta confinada: solo nombres con nuestro formato y siempre dentro de la carpeta del tipo. */
  const rutaDe = (tipo: ArchivoTipo, archivo: string): string | null => {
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
      // Se escribe en un temporal y se enlaza con el nombre final: nunca queda un archivo a medias
      // con ese nombre y nunca se pisa uno que ya existe (link falla con EEXIST).
      const tmp = path.join(path.dirname(full), `.tmp-${crypto.randomBytes(8).toString("hex")}`);
      try {
        await fs.promises.writeFile(tmp, contenido, { mode: 0o640, flag: "wx" });
        await fs.promises.link(tmp, full);
      } finally {
        await fs.promises.unlink(tmp).catch(() => undefined);
      }
    },

    async borrar(tipo, archivo) {
      if (!archivo) return;
      const full = rutaDe(tipo, archivo);
      if (!full) return;
      await fs.promises.unlink(full).catch(() => undefined);
    },

    async ubicar(tipo, archivo) {
      const full = rutaDe(tipo, archivo);
      if (!full) return null;
      try {
        // lstat: un enlace simbólico no se sigue (no puede apuntar fuera de la carpeta).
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
