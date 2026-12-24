import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import {
  COLUMNAS_INICIALES,
  parseComentario,
  parseDireccion,
  parseMover,
  parseNombreColumna,
  parseTarea,
  toId,
  TareasInputError,
  type TareaInput,
} from "./domain/tareasInput.js";
import {
  contentTypeDe,
  crearEnlace,
  enlaceValido,
  nombreAleatorio,
  nombreEnDiscoValido,
  validarImagen,
  type ImagenSubida,
} from "./domain/tareaImagenes.js";

/**
 * Kanban de Underc0de Day (antes tareas.php + tareas_api.php). Todo es por edición: cada pedido
 * trae la edición en la ruta y cada fila se busca SIEMPRE con su edición (una tarea, columna,
 * comentario o imagen de otra edición es "no existe").
 */

export type ColumnaRow = { id: number; nombre: string; orden: number };
export type TareaRow = {
  id: number;
  titulo: string;
  descripcion: string | null;
  columnaId: number;
  responsableId: number | null;
  responsable: string | null;
  prioridad: string;
  fechaEstimada: string | null;
  orden: number;
  nComentarios: number;
  nImagenes: number;
  createdAt?: string | Date;
};
export type ComentarioRow = { id: number; autor: string; texto: string; createdAt: string | Date };
export type ImagenRow = { id: number; archivo: string };

export interface ITareasRepository {
  edicionExiste(edicionId: number): Promise<boolean>;
  listColumnas(edicionId: number): Promise<ColumnaRow[]>;
  /** Crea las columnas iniciales si la edición no tiene ninguna (de forma segura ante pedidos simultáneos). */
  crearColumnasIniciales(edicionId: number, nombres: readonly string[]): Promise<void>;
  getColumna(edicionId: number, id: number): Promise<ColumnaRow | null>;
  createColumna(edicionId: number, nombre: string): Promise<ColumnaRow>;
  renameColumna(edicionId: number, id: number, nombre: string): Promise<boolean>;
  /** Borra si no tiene tareas y no es la última; devuelve el motivo si no se pudo. */
  deleteColumna(edicionId: number, id: number): Promise<"ok" | "no_existe" | "con_tareas" | "ultima">;
  moverColumna(edicionId: number, id: number, dir: "izq" | "der"): Promise<boolean>;
  listTareas(edicionId: number): Promise<TareaRow[]>;
  getTarea(edicionId: number, id: number): Promise<TareaRow | null>;
  staffDeEdicion(edicionId: number): Promise<Array<{ id: number; nombre: string }>>;
  staffExiste(edicionId: number, staffId: number): Promise<boolean>;
  createTarea(edicionId: number, input: TareaInput): Promise<number>;
  updateTarea(edicionId: number, id: number, input: TareaInput): Promise<boolean>;
  /** Borra la tarea (cascada a comentarios e imágenes) y devuelve los archivos de sus imágenes. */
  deleteTarea(edicionId: number, id: number): Promise<string[] | null>;
  /** Mueve la tarea a la columna y reordena la columna destino con esos ids (solo los de esa columna). */
  moverTarea(edicionId: number, id: number, columnaId: number, ordenIds: number[]): Promise<boolean>;
  listComentarios(tareaId: number): Promise<ComentarioRow[]>;
  createComentario(tareaId: number, autor: string, autorAdminId: number | null, texto: string): Promise<ComentarioRow>;
  getComentario(edicionId: number, id: number): Promise<{ id: number; autorAdminId: number | null } | null>;
  deleteComentario(edicionId: number, id: number): Promise<boolean>;
  listImagenes(tareaId: number): Promise<ImagenRow[]>;
  createImagen(tareaId: number, archivo: string): Promise<number>;
  /** Imagen de una tarea de la edición. */
  getImagen(edicionId: number, id: number): Promise<ImagenRow | null>;
  /** Imagen por id, sin edición (para servir el enlace firmado). */
  getImagenPorId(id: number): Promise<ImagenRow | null>;
  deleteImagen(edicionId: number, id: number): Promise<string | null>;
  nombreAdmin(adminId: number): Promise<string | null>;
}

export interface ITareasDisco {
  guardar(archivo: string, contenido: Buffer): Promise<void>;
  borrar(archivo: string): Promise<void>;
  ubicar(archivo: string): Promise<{ path: string; size: number } | null>;
}

export type Actor = { id: unknown; role?: unknown };

const err = (code: string, msg: string, status: number) => new CodedError(code, msg, status);
const noExiste = (que: string) => err(ERROR_CODES.UDY_TAR_NOT_FOUND, `${que} no existe.`, 404);

const ymd = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

/** Fecha y hora de Argentina "dd/mm/aaaa hh:mm" (DATE_FORMAT de PHP). */
export const fechaHoraAr = (v: string | Date): string => {
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  const ar = new Date(d.getTime() - 3 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(ar.getUTCDate())}/${p(ar.getUTCMonth() + 1)}/${ar.getUTCFullYear()} ${p(ar.getUTCHours())}:${p(ar.getUTCMinutes())}`;
};

/** Tope de imágenes por tarea (disco). */
export const IMAGENES_POR_TAREA_MAX = 20;

export const TareasService = (
  repo: ITareasRepository,
  disco: ITareasDisco,
  opts: { secret: string; now?: () => Date },
) => {
  const now = opts.now ?? (() => new Date());

  const edicion = async (raw: unknown): Promise<number> => {
    const id = toId(raw);
    if (id === null || !(await repo.edicionExiste(id))) throw noExiste("La edición");
    return id;
  };

  const tareaJson = (t: TareaRow) => ({
    id: t.id,
    titulo: t.titulo,
    descripcion: t.descripcion ?? "",
    columnaId: t.columnaId,
    responsableId: t.responsableId,
    responsable: t.responsable,
    prioridad: t.prioridad,
    fechaEstimada: ymd(t.fechaEstimada),
    orden: t.orden,
    nComentarios: t.nComentarios,
    nImagenes: t.nImagenes,
  });

  const imagenJson = (img: ImagenRow) => {
    const { exp, sig } = crearEnlace(opts.secret, img.id, img.archivo, now().getTime());
    return { id: img.id, url: `/ucday/tareas/imagenes/${img.id}/${exp}/${sig}` };
  };

  const comentarioJson = (c: ComentarioRow) => ({ id: c.id, autor: c.autor, texto: c.texto, fecha: fechaHoraAr(c.createdAt) });

  const validarRefs = async (ed: number, input: TareaInput) => {
    if (!(await repo.getColumna(ed, input.columnaId))) {
      throw new TareasInputError("La columna elegida no existe.", ERROR_CODES.UDY_TAR_REFERENCE);
    }
    // Como PHP: un responsable que no es del staff de la edición queda "sin asignar".
    if (input.responsableId !== null && !(await repo.staffExiste(ed, input.responsableId))) {
      input.responsableId = null;
    }
  };

  const tareaDe = async (ed: number, raw: unknown) => {
    const id = toId(raw);
    const t = id === null ? null : await repo.getTarea(ed, id);
    if (!t) throw noExiste("La tarea");
    return t;
  };

  return {
    /** Estado inicial del tablero (lo que tareas.php dejaba en window.UC_TAREAS). */
    async tablero(rawEd: unknown) {
      const ed = await edicion(rawEd);
      let columnas = await repo.listColumnas(ed);
      if (!columnas.length) {
        await repo.crearColumnasIniciales(ed, COLUMNAS_INICIALES);
        columnas = await repo.listColumnas(ed);
      }
      const [tareas, staff] = await Promise.all([repo.listTareas(ed), repo.staffDeEdicion(ed)]);
      // hoy: fecha de Argentina del servidor (las vencidas se marcan contra esto, como PHP).
      const hoy = new Date(now().getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
      return { columnas, tareas: tareas.map(tareaJson), staff, hoy };
    },

    async crearTarea(rawEd: unknown, body: unknown) {
      const ed = await edicion(rawEd);
      const input = parseTarea(body);
      await validarRefs(ed, input);
      const id = await repo.createTarea(ed, input);
      const t = await repo.getTarea(ed, id);
      return { tarea: tareaJson(t!) };
    },

    async editarTarea(rawEd: unknown, rawId: unknown, body: unknown) {
      const ed = await edicion(rawEd);
      const t = await tareaDe(ed, rawId);
      const input = parseTarea(body);
      await validarRefs(ed, input);
      if (!(await repo.updateTarea(ed, t.id, input))) throw noExiste("La tarea");
      return { tarea: tareaJson((await repo.getTarea(ed, t.id))!) };
    },

    async borrarTarea(rawEd: unknown, rawId: unknown) {
      const ed = await edicion(rawEd);
      const t = await tareaDe(ed, rawId);
      const archivos = await repo.deleteTarea(ed, t.id);
      if (archivos === null) throw noExiste("La tarea");
      for (const a of archivos) await disco.borrar(a).catch(() => undefined);
      return { id: t.id };
    },

    async moverTarea(rawEd: unknown, rawId: unknown, body: unknown) {
      const ed = await edicion(rawEd);
      const t = await tareaDe(ed, rawId);
      const { columnaId, ordenIds } = parseMover(body);
      if (!(await repo.getColumna(ed, columnaId))) {
        throw new TareasInputError("La columna destino no existe.", ERROR_CODES.UDY_TAR_REFERENCE);
      }
      await repo.moverTarea(ed, t.id, columnaId, ordenIds);
      return { id: t.id };
    },

    async detalleTarea(rawEd: unknown, rawId: unknown) {
      const ed = await edicion(rawEd);
      const t = await tareaDe(ed, rawId);
      const [comentarios, imagenes] = await Promise.all([repo.listComentarios(t.id), repo.listImagenes(t.id)]);
      return {
        tarea: {
          ...tareaJson(t),
          comentarios: comentarios.map(comentarioJson),
          imagenes: imagenes.filter((i) => nombreEnDiscoValido(i.archivo)).map(imagenJson),
        },
      };
    },

    /* Comentarios */

    async comentar(rawEd: unknown, rawTareaId: unknown, body: unknown, actor: Actor) {
      const ed = await edicion(rawEd);
      const t = await tareaDe(ed, rawTareaId);
      const texto = parseComentario(body);
      const adminId = toId(actor?.id);
      const nombre = adminId !== null ? await repo.nombreAdmin(adminId) : null;
      const autor = Array.from((nombre ?? "").trim() || "Usuario").slice(0, 120).join("");
      const c = await repo.createComentario(t.id, autor, adminId, texto);
      return { comentario: comentarioJson(c) };
    },

    /**
     * Distinto de PHP (bug: cualquiera borraba cualquier comentario): solo su autor o un Admin.
     * Como PHP, borrar uno que ya no está no es error.
     */
    async borrarComentario(rawEd: unknown, rawId: unknown, actor: Actor) {
      const ed = await edicion(rawEd);
      const id = toId(rawId);
      if (id === null) return { id };
      const c = await repo.getComentario(ed, id);
      if (!c) return { id };
      const adminId = toId(actor?.id);
      if (actor?.role !== "admin" && (adminId === null || c.autorAdminId !== adminId)) {
        throw err(ERROR_CODES.AUTH_ROLE_FORBIDDEN, "Solo quien escribió el comentario (o un Admin) puede borrarlo.", 403);
      }
      await repo.deleteComentario(ed, id);
      return { id };
    },

    /* Imágenes */

    async subirImagen(rawEd: unknown, rawTareaId: unknown, file: ImagenSubida | undefined) {
      const ed = await edicion(rawEd);
      const t = await tareaDe(ed, rawTareaId);
      const ext = validarImagen(file);
      if ((await repo.listImagenes(t.id)).length >= IMAGENES_POR_TAREA_MAX) {
        throw err(ERROR_CODES.UDY_TAR_CONFLICT, `La tarea ya tiene ${IMAGENES_POR_TAREA_MAX} imágenes. Borrá alguna para subir otra.`, 409);
      }
      const archivo = nombreAleatorio(ext);
      try {
        await disco.guardar(archivo, file!.buffer);
      } catch {
        throw err(ERROR_CODES.UDY_IMG_UPLOAD_FAILED, "No se pudo guardar la imagen.", 500);
      }
      let id: number;
      try {
        id = await repo.createImagen(t.id, archivo);
      } catch (e) {
        await disco.borrar(archivo).catch(() => undefined);
        throw e;
      }
      return { imagen: imagenJson({ id, archivo }) };
    },

    async borrarImagen(rawEd: unknown, rawId: unknown) {
      const ed = await edicion(rawEd);
      const id = toId(rawId);
      if (id !== null) {
        const archivo = await repo.deleteImagen(ed, id);
        if (archivo) await disco.borrar(archivo).catch(() => undefined);
      }
      return { id };
    },

    /** Sirve una imagen con el enlace firmado (sin token: la firma es la autorización). */
    async servirImagen(rawId: unknown, rawExp: unknown, rawSig: unknown) {
      const id = toId(rawId);
      const exp = typeof rawExp === "string" && /^\d{1,12}$/.test(rawExp) ? Number(rawExp) : NaN;
      const invalido = () =>
        err(ERROR_CODES.UDY_IMG_LINK_INVALID, "El enlace venció o no es válido. Volvé a abrir la tarea.", 403);
      if (id === null || !Number.isSafeInteger(exp) || typeof rawSig !== "string") throw invalido();
      const img = await repo.getImagenPorId(id);
      if (!img || !nombreEnDiscoValido(img.archivo)) throw invalido();
      if (!enlaceValido(opts.secret, id, img.archivo, exp, rawSig, now().getTime())) throw invalido();
      const ubicado = await disco.ubicar(img.archivo);
      if (!ubicado) throw noExiste("La imagen");
      return {
        path: ubicado.path,
        headers: {
          "Content-Type": contentTypeDe(img.archivo),
          "Content-Length": String(ubicado.size),
          "Content-Disposition": "inline",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "Cache-Control": "private, max-age=600",
          "Referrer-Policy": "no-referrer",
          "X-Frame-Options": "DENY",
          "Cross-Origin-Resource-Policy": "cross-origin",
        },
      };
    },

    /* Columnas */

    async crearColumna(rawEd: unknown, body: unknown) {
      const ed = await edicion(rawEd);
      return { columna: await repo.createColumna(ed, parseNombreColumna(body)) };
    },

    async renombrarColumna(rawEd: unknown, rawId: unknown, body: unknown) {
      const ed = await edicion(rawEd);
      const id = toId(rawId);
      const nombre = parseNombreColumna(body);
      if (id === null || !(await repo.renameColumna(ed, id, nombre))) throw noExiste("La columna");
      return { id, nombre };
    },

    async borrarColumna(rawEd: unknown, rawId: unknown) {
      const ed = await edicion(rawEd);
      const id = toId(rawId);
      if (id === null) throw noExiste("La columna");
      const r = await repo.deleteColumna(ed, id);
      if (r === "no_existe") throw noExiste("La columna");
      if (r === "con_tareas") {
        throw err(ERROR_CODES.UDY_TAR_CONFLICT, "La columna tiene tarjetas. Movelas o borralas antes de eliminar la columna.", 409);
      }
      if (r === "ultima") throw err(ERROR_CODES.UDY_TAR_CONFLICT, "Tiene que quedar al menos una columna.", 409);
      return { id };
    },

    async moverColumna(rawEd: unknown, rawId: unknown, body: unknown) {
      const ed = await edicion(rawEd);
      const id = toId(rawId);
      if (id === null || !(await repo.getColumna(ed, id))) throw noExiste("La columna");
      await repo.moverColumna(ed, id, parseDireccion(body));
      return { columnas: await repo.listColumnas(ed) };
    },
  };
};

export type ITareasService = ReturnType<typeof TareasService>;
