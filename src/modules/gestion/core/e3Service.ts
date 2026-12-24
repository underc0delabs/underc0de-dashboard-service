import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import {
  ARCHIVO_CONFIG,
  ARCHIVO_TIPOS,
  ArchivoError,
  CONTENT_TYPES,
  contentDisposition,
  crearEnlace,
  disposicionDe,
  enlaceValido,
  extensionDe,
  nombreAleatorio,
  nombreEnDiscoValido,
  validarArchivo,
  type ArchivoSubido,
  type ArchivoTipo,
  type ArchivoValidado,
} from "./domain/archivos.js";
import {
  estadoPasantia,
  hoyAr,
  parseEmpresaFilters,
  parseEmpresaInput,
  parsePasanteFilters,
  parsePasanteInput,
  parsePasantiaFilters,
  parsePasantiaInput,
  parsePublicacionFilters,
  parsePublicacionInput,
  type EmpresaFilters,
  type EmpresaInput,
  type EstadoPasantia,
  type PasanteFilters,
  type PasanteInput,
  type PasantiaFilters,
  type PasantiaInput,
  type PublicacionFilters,
  type PublicacionInput,
} from "./domain/e3Input.js";
import { toId } from "./domain/gestionInput.js";
import { GestionForeignKeyError } from "./gestionService.js";

/**
 * Empresas, pasantes, pasantías y publicaciones de la gestión interna, con sus adjuntos
 * (logo y contrato, CV, flyer). Mismo comportamiento que los .php del sistema viejo:
 * - los archivos se validan y guardan solo si los datos de texto están bien;
 * - si falla un archivo se descartan los demás (no quedan huérfanos);
 * - al reemplazar, el archivo anterior se borra recién cuando el nuevo quedó guardado;
 * - al borrar el registro se borran sus archivos.
 */

/** Archivo guardado: nombre en disco + nombre original. */
export type ArchivoRef = { archivo: string; nombre: string };

export type ArchivoInfo = { nombre: string; tipo: string; url?: string } | null;

export type EmpresaRow = {
  id: number;
  nombre: string;
  encargado: string;
  telefono: string;
  web: string | null;
  instagram: string | null;
  contactada: boolean;
  realizaDonacion: boolean;
  tipoDonacionId: number | null;
  tipoDonacion: string | null;
  tipoAcuerdo: string | null;
  logoArchivo: string | null;
  logoNombre: string | null;
  contratoArchivo: string | null;
  contratoNombre: string | null;
  pasantias?: number;
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

export type PasanteRow = {
  id: number;
  nombreApellido: string;
  telefono: string;
  email: string | null;
  institutoId: number | null;
  instituto: string | null;
  tipoPractica: "profesional" | "solidaria";
  insercionLaboral: boolean;
  cvArchivo: string | null;
  cvNombre: string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

export type PasantiaRow = {
  id: number;
  pasanteId: number;
  pasante: string;
  empresaId: number;
  empresa: string;
  modalidad: "presencial" | "remoto" | "hibrido";
  fechaInicio: string;
  fechaFin: string | null;
  tieneSeguro: boolean;
  notas: string | null;
  estado?: EstadoPasantia;
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

export type PublicacionRow = {
  id: number;
  titulo: string;
  descripcion: string | null;
  medios: string[];
  estado: "pendiente" | "programada" | "publicada" | "cancelada";
  fechaPublicacion: string;
  flyerArchivo: string | null;
  flyerNombre: string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

export type Opcion = { id: number; text: string };

/** Lo que el repositorio guarda de archivos en un alta o edición (solo los que cambian). */
export type EmpresaArchivos = { logo?: ArchivoRef; contrato?: ArchivoRef };

export interface IGestionE3Repository {
  listEmpresas(f: EmpresaFilters): Promise<EmpresaRow[]>;
  getEmpresa(id: number): Promise<EmpresaRow | null>;
  /** Alta → id. */
  createEmpresa(data: EmpresaInput, files: EmpresaArchivos): Promise<number>;
  /** Edición → archivos anteriores de los campos reemplazados, o null si no existe. */
  updateEmpresa(id: number, data: EmpresaInput, files: EmpresaArchivos): Promise<{ logo?: string | null; contrato?: string | null } | null>;
  /** Borra y devuelve los archivos que tenía, o null si no existe. GestionForeignKeyError si tiene pasantías. */
  deleteEmpresa(id: number): Promise<{ logo: string | null; contrato: string | null } | null>;

  listPasantes(f: PasanteFilters): Promise<PasanteRow[]>;
  getPasante(id: number): Promise<PasanteRow | null>;
  createPasante(data: PasanteInput, cv?: ArchivoRef): Promise<number>;
  updatePasante(id: number, data: PasanteInput, cv?: ArchivoRef): Promise<{ cv?: string | null } | null>;
  deletePasante(id: number): Promise<{ cv: string | null } | null>;

  listPasantias(f: PasantiaFilters, hoy: string): Promise<PasantiaRow[]>;
  getPasantia(id: number): Promise<PasantiaRow | null>;
  savePasantia(id: number | null, data: PasantiaInput): Promise<number | null>;
  deletePasantia(id: number): Promise<boolean>;

  listPublicaciones(f: PublicacionFilters): Promise<PublicacionRow[]>;
  getPublicacion(id: number): Promise<PublicacionRow | null>;
  createPublicacion(data: PublicacionInput, flyer?: ArchivoRef): Promise<number>;
  updatePublicacion(id: number, data: PublicacionInput, flyer?: ArchivoRef): Promise<{ flyer?: string | null } | null>;
  deletePublicacion(id: number): Promise<{ flyer: string | null } | null>;

  tipoDonacionExists(id: number): Promise<boolean>;
  institutoExists(id: number): Promise<boolean>;
  pasanteExists(id: number): Promise<boolean>;
  empresaExists(id: number): Promise<boolean>;
  opciones(): Promise<{ tiposDonacion: Opcion[]; institutos: Opcion[]; pasantes: Opcion[]; empresas: Opcion[] }>;
  /** Nombre en disco y original del archivo de ese tipo para ese registro (o null). */
  archivoDe(tipo: ArchivoTipo, id: number): Promise<{ archivo: string; nombre: string | null } | null>;
}

/** Disco de los adjuntos (ver infrastructure/gestionArchivos.ts). */
export interface IGestionArchivos {
  guardar(tipo: ArchivoTipo, archivo: string, contenido: Buffer): Promise<void>;
  /** Nunca lanza: si no existe, no pasa nada. */
  borrar(tipo: ArchivoTipo, archivo: string | null | undefined): Promise<void>;
  /** Ruta absoluta confinada a la carpeta del tipo, si existe y es un archivo. */
  ubicar(tipo: ArchivoTipo, archivo: string): Promise<{ path: string; size: number } | null>;
}

export type ArchivosSubidos = Partial<Record<string, ArchivoSubido>>;

export type ArchivoServido = {
  path: string;
  size: number;
  headers: Record<string, string>;
};

const err = (code: string, msg: string, status: number) => new CodedError(code, msg, status);

const routeId = (v: unknown, notFound: () => Error): number => {
  const id = toId(v);
  if (id === null) throw notFound();
  return id;
};

const NF = {
  empresa: () => err(ERROR_CODES.GEM_NOT_FOUND, "No se encontró la empresa.", 404),
  pasante: () => err(ERROR_CODES.GPS_NOT_FOUND, "No se encontró el pasante.", 404),
  pasantia: () => err(ERROR_CODES.GPN_NOT_FOUND, "No se encontró la pasantía.", 404),
  publicacion: () => err(ERROR_CODES.GPB_NOT_FOUND, "No se encontró la publicación.", 404),
  archivo: () => err(ERROR_CODES.GAR_NOT_FOUND, "Archivo no encontrado.", 404),
};

/** Qué campos de archivo acepta cada módulo. */
export const CAMPOS_ARCHIVO = {
  empresas: ["logo", "contrato"],
  pasantes: ["cv"],
  publicaciones: ["flyer"],
} as const satisfies Record<string, readonly ArchivoTipo[]>;

export type EnlaceArchivo = { url: string; nombre: string; expiresAt: string };

export interface IGestionE3Service {
  listEmpresas(query: unknown): Promise<unknown[]>;
  getEmpresa(id: unknown): Promise<unknown>;
  createEmpresa(body: unknown, files: ArchivosSubidos): Promise<unknown>;
  updateEmpresa(id: unknown, body: unknown, files: ArchivosSubidos): Promise<unknown>;
  deleteEmpresa(id: unknown): Promise<{ id: number }>;
  listPasantes(query: unknown): Promise<unknown[]>;
  getPasante(id: unknown): Promise<unknown>;
  createPasante(body: unknown, files: ArchivosSubidos): Promise<unknown>;
  updatePasante(id: unknown, body: unknown, files: ArchivosSubidos): Promise<unknown>;
  deletePasante(id: unknown): Promise<{ id: number }>;
  listPasantias(query: unknown): Promise<unknown[]>;
  getPasantia(id: unknown): Promise<unknown>;
  createPasantia(body: unknown): Promise<unknown>;
  updatePasantia(id: unknown, body: unknown): Promise<unknown>;
  deletePasantia(id: unknown): Promise<{ id: number }>;
  listPublicaciones(query: unknown): Promise<unknown[]>;
  getPublicacion(id: unknown): Promise<unknown>;
  createPublicacion(body: unknown, files: ArchivosSubidos): Promise<unknown>;
  updatePublicacion(id: unknown, body: unknown, files: ArchivosSubidos): Promise<unknown>;
  deletePublicacion(id: unknown): Promise<{ id: number }>;
  opciones(): Promise<unknown>;
  /** Enlace firmado (10-15 min) para ver o descargar un adjunto. */
  enlace(tipo: unknown, id: unknown): Promise<EnlaceArchivo>;
  /** Valida el enlace firmado y devuelve el archivo a servir con sus cabeceras. */
  servir(tipo: unknown, id: unknown, exp: unknown, sig: unknown): Promise<ArchivoServido>;
}

export const GestionE3Service = (
  repo: IGestionE3Repository,
  disco: IGestionArchivos,
  opts: { secret: string; now?: () => Date },
): IGestionE3Service => {
  const now = opts.now ?? (() => new Date());

  const enlaceDe = (tipo: ArchivoTipo, id: number, archivo: string): { path: string; exp: number } => {
    const { exp, sig } = crearEnlace(opts.secret, tipo, id, archivo, now().getTime());
    return { path: `/gestion/archivos/${tipo}/${id}/${exp}/${sig}`, exp };
  };

  const info = (tipo: ArchivoTipo, id: number, archivo: string | null, nombre: string | null, conUrl: boolean): ArchivoInfo => {
    if (!archivo) return null;
    const ext = extensionDe(archivo);
    const out: { nombre: string; tipo: string; url?: string } = { nombre: nombre || archivo, tipo: ext };
    if (conUrl) out.url = enlaceDe(tipo, id, archivo).path;
    return out;
  };

  const esImagen = (archivo: string | null) => !!archivo && ["png", "jpg", "jpeg", "svg"].includes(extensionDe(archivo));

  // Nunca se exponen los nombres en disco: solo el original, la extensión y (para imágenes) un enlace firmado.
  const empresaOut = (r: EmpresaRow) => {
    const { logoArchivo, logoNombre, contratoArchivo, contratoNombre, ...rest } = r;
    return {
      ...rest,
      logo: info("logo", r.id, logoArchivo, logoNombre, true),
      contrato: info("contrato", r.id, contratoArchivo, contratoNombre, false),
    };
  };
  const pasanteOut = (r: PasanteRow) => {
    const { cvArchivo, cvNombre, ...rest } = r;
    return { ...rest, cv: info("cv", r.id, cvArchivo, cvNombre, false) };
  };
  const publicacionOut = (r: PublicacionRow) => {
    const { flyerArchivo, flyerNombre, ...rest } = r;
    return { ...rest, flyer: info("flyer", r.id, flyerArchivo, flyerNombre, esImagen(flyerArchivo)) };
  };
  const pasantiaOut = (r: PasantiaRow) => ({ ...r, estado: estadoPasantia(r.fechaInicio, r.fechaFin, hoyAr(now())) });

  /**
   * Valida y guarda en disco los archivos de los campos permitidos. Campos de archivo que no
   * corresponden al módulo → error (no se ignoran en silencio).
   */
  const procesarArchivos = async (
    campos: readonly ArchivoTipo[],
    files: ArchivosSubidos,
  ): Promise<Partial<Record<ArchivoTipo, ArchivoRef>>> => {
    for (const k of Object.keys(files ?? {})) {
      if (!(campos as readonly string[]).includes(k)) {
        throw new ArchivoError(ERROR_CODES.GAR_UNEXPECTED_FIELD, "Se envió un archivo que esta sección no acepta.");
      }
    }
    const validados: ArchivoValidado[] = [];
    const errores: ArchivoError[] = [];
    for (const tipo of campos) {
      const f = files?.[tipo];
      if (!f) continue;
      try {
        validados.push(validarArchivo(tipo, f));
      } catch (e) {
        if (e instanceof ArchivoError) errores.push(e);
        else throw e;
      }
    }
    if (errores.length) {
      throw new ArchivoError(errores[0].code, errores.map((e) => e.message).join(" "), errores[0].status);
    }
    const guardados: Partial<Record<ArchivoTipo, ArchivoRef>> = {};
    try {
      for (const v of validados) {
        const archivo = nombreAleatorio(v.tipo, v.ext);
        await disco.guardar(v.tipo, archivo, v.buffer);
        guardados[v.tipo] = { archivo, nombre: v.nombreOriginal };
      }
    } catch (e) {
      await descartar(guardados);
      throw new ArchivoError(
        ERROR_CODES.GAR_STORAGE_FAILED,
        "No se pudo guardar el archivo en el servidor. Probá de nuevo.",
        500,
      );
    }
    return guardados;
  };

  const descartar = async (refs: Partial<Record<ArchivoTipo, ArchivoRef>>) => {
    for (const [tipo, ref] of Object.entries(refs)) await disco.borrar(tipo as ArchivoTipo, ref?.archivo);
  };

  /** Escribe en la base; si falla, borra los archivos nuevos. */
  const conArchivos = async <T>(nuevos: Partial<Record<ArchivoTipo, ArchivoRef>>, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      await descartar(nuevos);
      throw e;
    }
  };

  const borrarAnteriores = async (previos: Partial<Record<ArchivoTipo, string | null>> | null | undefined) => {
    for (const [tipo, archivo] of Object.entries(previos ?? {})) await disco.borrar(tipo as ArchivoTipo, archivo);
  };

  const ref = (code: string, msg: string) => err(code, msg, 400);

  /* ---- Empresas ---- */
  const checkEmpresa = async (data: EmpresaInput) => {
    if (data.tipoDonacionId !== null && !(await repo.tipoDonacionExists(data.tipoDonacionId))) {
      throw ref(ERROR_CODES.GEM_INVALID_REFERENCE, "El tipo de donación elegido no existe.");
    }
  };
  const fkEmpresa = (e: unknown) =>
    e instanceof GestionForeignKeyError ? ref(ERROR_CODES.GEM_INVALID_REFERENCE, "El tipo de donación elegido no existe.") : e;

  /* ---- Pasantes ---- */
  const checkPasante = async (data: PasanteInput) => {
    if (data.institutoId !== null && !(await repo.institutoExists(data.institutoId))) {
      throw ref(ERROR_CODES.GPS_INVALID_REFERENCE, "La institución elegida no existe.");
    }
  };
  const fkPasante = (e: unknown) =>
    e instanceof GestionForeignKeyError ? ref(ERROR_CODES.GPS_INVALID_REFERENCE, "La institución elegida no existe.") : e;

  /* ---- Pasantías ---- */
  const badPasantiaRef = () => ref(ERROR_CODES.GPN_INVALID_REFERENCE, "El pasante o la empresa elegidos no existen.");
  const checkPasantia = async (data: PasantiaInput) => {
    const [p, e] = await Promise.all([repo.pasanteExists(data.pasanteId), repo.empresaExists(data.empresaId)]);
    if (!p || !e) throw badPasantiaRef();
  };

  const eliminar = async <T>(id: number, del: (id: number) => Promise<T | null>, notFound: () => Error, inUse: () => Error) => {
    let previo: T | null;
    try {
      previo = await del(id);
    } catch (e) {
      if (e instanceof GestionForeignKeyError) throw inUse();
      throw e;
    }
    if (previo === null) throw notFound();
    return previo;
  };

  return {
    async listEmpresas(query) {
      return (await repo.listEmpresas(parseEmpresaFilters(query))).map(empresaOut);
    },
    async getEmpresa(id) {
      const row = await repo.getEmpresa(routeId(id, NF.empresa));
      if (!row) throw NF.empresa();
      return empresaOut(row);
    },
    async createEmpresa(body, files) {
      const data = parseEmpresaInput(body);
      await checkEmpresa(data);
      const nuevos = await procesarArchivos(CAMPOS_ARCHIVO.empresas, files);
      let id: number;
      try {
        id = await conArchivos(nuevos, () => repo.createEmpresa(data, nuevos));
      } catch (e) {
        throw fkEmpresa(e);
      }
      return empresaOut((await repo.getEmpresa(id)) as EmpresaRow);
    },
    async updateEmpresa(rawId, body, files) {
      const id = routeId(rawId, NF.empresa);
      const data = parseEmpresaInput(body);
      await checkEmpresa(data);
      const nuevos = await procesarArchivos(CAMPOS_ARCHIVO.empresas, files);
      let previos;
      try {
        previos = await conArchivos(nuevos, () => repo.updateEmpresa(id, data, nuevos));
      } catch (e) {
        throw fkEmpresa(e);
      }
      if (previos === null) {
        await descartar(nuevos);
        throw NF.empresa();
      }
      await borrarAnteriores(previos);
      return empresaOut((await repo.getEmpresa(id)) as EmpresaRow);
    },
    async deleteEmpresa(rawId) {
      const id = routeId(rawId, NF.empresa);
      const previo = await eliminar(id, (n) => repo.deleteEmpresa(n), NF.empresa, () =>
        err(ERROR_CODES.GEM_IN_USE, "No se pudo eliminar: la empresa tiene pasantías asociadas.", 409),
      );
      await borrarAnteriores(previo);
      return { id };
    },

    async listPasantes(query) {
      return (await repo.listPasantes(parsePasanteFilters(query))).map(pasanteOut);
    },
    async getPasante(id) {
      const row = await repo.getPasante(routeId(id, NF.pasante));
      if (!row) throw NF.pasante();
      return pasanteOut(row);
    },
    async createPasante(body, files) {
      const data = parsePasanteInput(body);
      await checkPasante(data);
      const nuevos = await procesarArchivos(CAMPOS_ARCHIVO.pasantes, files);
      let id: number;
      try {
        id = await conArchivos(nuevos, () => repo.createPasante(data, nuevos.cv));
      } catch (e) {
        throw fkPasante(e);
      }
      return pasanteOut((await repo.getPasante(id)) as PasanteRow);
    },
    async updatePasante(rawId, body, files) {
      const id = routeId(rawId, NF.pasante);
      const data = parsePasanteInput(body);
      await checkPasante(data);
      const nuevos = await procesarArchivos(CAMPOS_ARCHIVO.pasantes, files);
      let previos;
      try {
        previos = await conArchivos(nuevos, () => repo.updatePasante(id, data, nuevos.cv));
      } catch (e) {
        throw fkPasante(e);
      }
      if (previos === null) {
        await descartar(nuevos);
        throw NF.pasante();
      }
      await borrarAnteriores(previos);
      return pasanteOut((await repo.getPasante(id)) as PasanteRow);
    },
    async deletePasante(rawId) {
      const id = routeId(rawId, NF.pasante);
      const previo = await eliminar(id, (n) => repo.deletePasante(n), NF.pasante, () =>
        err(ERROR_CODES.GPS_IN_USE, "No se pudo eliminar: el pasante tiene pasantías asociadas.", 409),
      );
      await borrarAnteriores(previo);
      return { id };
    },

    async listPasantias(query) {
      return (await repo.listPasantias(parsePasantiaFilters(query), hoyAr(now()))).map(pasantiaOut);
    },
    async getPasantia(id) {
      const row = await repo.getPasantia(routeId(id, NF.pasantia));
      if (!row) throw NF.pasantia();
      return pasantiaOut(row);
    },
    async createPasantia(body) {
      const data = parsePasantiaInput(body);
      await checkPasantia(data);
      let id: number | null;
      try {
        id = await repo.savePasantia(null, data);
      } catch (e) {
        if (e instanceof GestionForeignKeyError) throw badPasantiaRef();
        throw e;
      }
      return pasantiaOut((await repo.getPasantia(id as number)) as PasantiaRow);
    },
    async updatePasantia(rawId, body) {
      const id = routeId(rawId, NF.pasantia);
      const data = parsePasantiaInput(body);
      await checkPasantia(data);
      let saved: number | null;
      try {
        saved = await repo.savePasantia(id, data);
      } catch (e) {
        if (e instanceof GestionForeignKeyError) throw badPasantiaRef();
        throw e;
      }
      if (saved === null) throw NF.pasantia();
      return pasantiaOut((await repo.getPasantia(id)) as PasantiaRow);
    },
    async deletePasantia(rawId) {
      const id = routeId(rawId, NF.pasantia);
      if (!(await repo.deletePasantia(id))) throw NF.pasantia();
      return { id };
    },

    async listPublicaciones(query) {
      return (await repo.listPublicaciones(parsePublicacionFilters(query))).map(publicacionOut);
    },
    async getPublicacion(id) {
      const row = await repo.getPublicacion(routeId(id, NF.publicacion));
      if (!row) throw NF.publicacion();
      return publicacionOut(row);
    },
    async createPublicacion(body, files) {
      const data = parsePublicacionInput(body);
      const nuevos = await procesarArchivos(CAMPOS_ARCHIVO.publicaciones, files);
      const id = await conArchivos(nuevos, () => repo.createPublicacion(data, nuevos.flyer));
      return publicacionOut((await repo.getPublicacion(id)) as PublicacionRow);
    },
    async updatePublicacion(rawId, body, files) {
      const id = routeId(rawId, NF.publicacion);
      const data = parsePublicacionInput(body);
      const nuevos = await procesarArchivos(CAMPOS_ARCHIVO.publicaciones, files);
      const previos = await conArchivos(nuevos, () => repo.updatePublicacion(id, data, nuevos.flyer));
      if (previos === null) {
        await descartar(nuevos);
        throw NF.publicacion();
      }
      await borrarAnteriores(previos);
      return publicacionOut((await repo.getPublicacion(id)) as PublicacionRow);
    },
    async deletePublicacion(rawId) {
      const id = routeId(rawId, NF.publicacion);
      const previo = await eliminar(id, (n) => repo.deletePublicacion(n), NF.publicacion, NF.publicacion);
      await borrarAnteriores(previo);
      return { id };
    },

    opciones: () => repo.opciones(),

    async enlace(rawTipo, rawId) {
      const tipo = ARCHIVO_TIPOS.find((t) => t === rawTipo);
      if (!tipo) throw NF.archivo();
      const id = routeId(rawId, NF.archivo);
      const a = await repo.archivoDe(tipo, id);
      if (!a || !nombreEnDiscoValido(tipo, a.archivo)) throw NF.archivo();
      const { path, exp } = enlaceDe(tipo, id, a.archivo);
      return { url: path, nombre: a.nombre || a.archivo, expiresAt: new Date(exp * 1000).toISOString() };
    },

    async servir(rawTipo, rawId, rawExp, rawSig) {
      const tipo = ARCHIVO_TIPOS.find((t) => t === rawTipo);
      const id = toId(rawId);
      const exp = typeof rawExp === "string" && /^\d{1,12}$/.test(rawExp) ? Number(rawExp) : NaN;
      const invalido = () =>
        err(ERROR_CODES.GAR_LINK_INVALID, "El enlace venció o no es válido. Volvé a abrirlo desde el panel.", 403);
      if (!tipo || id === null || !Number.isSafeInteger(exp) || typeof rawSig !== "string") throw invalido();
      const a = await repo.archivoDe(tipo, id);
      // Sin registro o con otro archivo: la firma (que incluye el nombre en disco) no puede coincidir.
      if (!a || !nombreEnDiscoValido(tipo, a.archivo)) throw invalido();
      if (!enlaceValido(opts.secret, tipo, id, a.archivo, exp, rawSig, now().getTime())) throw invalido();
      const ubicado = await disco.ubicar(tipo, a.archivo);
      if (!ubicado) throw NF.archivo();
      const ext = extensionDe(a.archivo);
      return {
        path: ubicado.path,
        size: ubicado.size,
        headers: {
          "Content-Type": CONTENT_TYPES[ext] ?? "application/octet-stream",
          "Content-Length": String(ubicado.size),
          "Content-Disposition": contentDisposition(disposicionDe(tipo, ext), a.nombre || a.archivo),
          "X-Content-Type-Options": "nosniff",
          // Un SVG (o lo que sea) abierto directo no puede correr scripts ni cargar nada.
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          "Cache-Control": "private, max-age=600",
          "Referrer-Policy": "no-referrer",
          "X-Frame-Options": "DENY",
          "Cross-Origin-Resource-Policy": "cross-origin",
        },
      };
    },
  };
};

export { ARCHIVO_CONFIG };
