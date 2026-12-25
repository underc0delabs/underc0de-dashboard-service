import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { contentDisposition } from "../../gestion/core/domain/archivos.js";
import {
  IMAGEN_CONTENT_TYPES,
  crearEnlace,
  enlaceValido,
  nombreAleatorio,
  nombreEnDiscoValido,
  urlEnlace,
  validarImagen,
  type ImagenSubida,
} from "./domain/archivos.js";
import { consultarDolar, estadoDolar, tipoValido, type DolarConfig, type DolarEstado, type HttpGetJson } from "./domain/dolar.js";
import {
  ENTIDADES,
  camposExport,
  camposImport,
  entidadDe,
  metaPublica,
  type Campo,
  type Entidad,
  type EntidadKey,
} from "./domain/entidades.js";
import {
  UcdayInputError,
  fechaValida,
  formatoFecha,
  formatoMonto,
  normHeader,
  normalizarCampo,
  normalizarFecha,
  parseDecimal,
  parseEntidad,
  toId,
  type DatosEntidad,
} from "./domain/valores.js";
import { calcularDashboard, type DashboardDatos } from "./domain/dashboard.js";
import { calcularComparativo, type ComparativoDatos } from "./domain/comparativo.js";
import { entidadCopiable, parseIds, planCopia, type EntidadCopiable, type FilaFuente } from "./domain/copias.js";

export type { DashboardDatos } from "./domain/dashboard.js";

/**
 * Underc0de Day (antes underc0deday.com/backoffice): ediciones, CRUD de todos los módulos,
 * opciones de los selectores, export/import, dashboard y cotización del dólar.
 * Todo lo de una edición se busca SIEMPRE con su edicion_id (una fila de otra edición es 404) y
 * las relaciones elegidas tienen que ser de la misma edición.
 */
export type Edicion = {
  id: number;
  nombre: string;
  anio: number;
  fecha_evento: string | null;
  event_id: string | null;
  evento_titulo: string | null;
  importada: boolean;
  /** Edición histórica cargada del sitio público: solo empresas, sin montos. */
  datos_parciales?: boolean;
  nota?: string | null;
  /** Cotización del dólar de la edición (para el comparativo); null = se usa la actual. */
  cotizacion_dolar?: number | null;
  created_at?: unknown;
  updated_at?: unknown;
};
export type EdicionInput = {
  nombre: string;
  anio: number;
  fecha_evento: string | null;
  event_id: string | null;
  /** undefined = no se cambia (el panel viejo no lo manda). */
  cotizacion_dolar?: number | null;
};

/** Qué se trae de la edición elegida al crear una nueva. */
export type CopiaNueva = { catalogos: boolean; empresas: boolean; staff: boolean };

export type FiltrosLista = {
  q: string | null;
  filtros: Record<string, unknown>;
  sort: string | null;
  dir: "asc" | "desc";
  page: number;
  /** 0 = sin paginar (export). */
  perPage: number;
};

export type AreaDisp = { id: number; text: string; cap: number; ocupados: number; disp: number };
export type Opciones = {
  empresas: Array<{ id: number; text: string; amiga: boolean }>;
  niveles_sponsoreo: Array<{ id: number; text: string; precio: number }>;
  staff: Array<{ id: number; text: string }>;
  tipos_stand: Array<{ id: number; text: string }>;
  areas: AreaDisp[];
};

export type LogoRef = { archivo: string; nombre: string };

export interface IUcdayRepository {
  listEdiciones(): Promise<Edicion[]>;
  getEdicion(id: number): Promise<Edicion | null>;
  eventoExiste(eventId: string): Promise<boolean>;
  createEdicion(d: EdicionInput, copiarDe: number | null): Promise<number>;
  updateEdicion(id: number, d: EdicionInput): Promise<boolean>;
  contarDatosEdicion(id: number): Promise<number>;
  deleteEdicion(id: number): Promise<boolean>;
  getConfig(claves: string[]): Promise<Record<string, string | null>>;
  setConfig(valores: Record<string, string | null>): Promise<void>;
  list(e: Entidad, ed: number, f: FiltrosLista): Promise<{ rows: any[]; total: number }>;
  get(e: Entidad, ed: number, id: number): Promise<any | null>;
  create(e: Entidad, ed: number, d: DatosEntidad, logo?: LogoRef | null): Promise<number>;
  /** logo: undefined = no cambia; null = se quita. Devuelve el logo anterior o null si no existe. */
  update(e: Entidad, ed: number, id: number, d: DatosEntidad, logo?: LogoRef | null): Promise<{ logoAnterior: string | null } | null>;
  remove(e: Entidad, ed: number, id: number): Promise<{ logo: string | null } | null>;
  idsEnEdicion(rel: EntidadKey, ed: number, ids: number[]): Promise<number[]>;
  idsPorNombre(rel: EntidadKey, ed: number): Promise<Array<{ id: number; label: string }>>;
  sugerencias(e: Entidad, ed: number, campo: string): Promise<string[]>;
  logoDe(id: number): Promise<{ archivo: string | null; nombre: string | null } | null>;
  opciones(ed: number, excluirEmpresaId?: number | null): Promise<Opciones>;
  dashboard(ed: number): Promise<DashboardDatos>;
  /* E3: multi-edición */
  filasParaCopiar(e: EntidadCopiable, desde: number, hacia: number, ids: number[] | null): Promise<{ fuente: FilaFuente[]; destino: Array<{ id: number; origen_id: number | null; nombre: string }> }>;
  /** Inserta en `hacia` (y SOLO ahí) las copias; vuelve a mirar duplicados dentro de la transacción. Devuelve ids de la fuente. */
  insertarCopias(e: EntidadCopiable, hacia: number, items: Array<{ fila: FilaFuente; logo: LogoRef | null }>): Promise<{ insertadas: number[]; omitidas: number[] }>;
  datosComparativo(): Promise<ComparativoDatos>;
}

export interface IUcdayArchivosPort {
  guardar(tipo: "logo", archivo: string, contenido: Buffer): Promise<void>;
  borrar(tipo: "logo", archivo: string | null | undefined): Promise<void>;
  ubicar(tipo: "logo", archivo: string): Promise<{ path: string; size: number } | null>;
  /** Contenido de un archivo nuestro (para duplicar el logo al copiar una empresa). */
  leer(tipo: "logo", archivo: string): Promise<Buffer>;
}

export type ArchivoServido = { path: string; headers: Record<string, string> };

const DOLAR_CLAVES = ["dolar_modo", "dolar_tipo", "cotizacion_dolar", "dolar_actualizado", "dolar_ultimo_intento"];

export const PER_PAGE_DEFAULT = 25; // ROWS_PER_PAGE del config.php viejo
export const IMPORT_MAX_FILAS = 5000;
export const IMPORT_MAX_COLUMNAS = 100;
export const IMPORT_MAX_CELDA = 10000;

const notFound = (msg = "No se encontró el registro.") => new CodedError(ERROR_CODES.UDY_NOT_FOUND, msg, 404);
const invalidRef = (msg: string) => new CodedError(ERROR_CODES.UDY_INVALID_REFERENCE, msg, 400);
const importError = (msg: string) => new CodedError(ERROR_CODES.UDY_IMPORT, msg, 400);

const searchText = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s.slice(0, 100) : null;
};

/** Filtros del listado (como fetch_list): lo inválido se ignora. Parámetros: q, f_<campo>, sort, dir, page, perPage. */
export const parseFiltros = (e: Entidad, query: any, paginar = true): FiltrosLista => {
  const qy = query && typeof query === "object" ? query : {};
  const filtros: Record<string, unknown> = {};
  for (const f of e.fields.filter((x) => x.filter)) {
    const raw = qy[`f_${f.name}`];
    if (typeof raw !== "string" || raw.trim() === "") continue;
    const v = raw.trim();
    if (f.type === "bool") {
      if (["1", "sí", "si", "true"].includes(v.toLowerCase())) filtros[f.name] = true;
      else if (["0", "no", "false"].includes(v.toLowerCase())) filtros[f.name] = false;
    } else if (f.type === "fk") {
      const id = toId(v);
      if (id !== null) filtros[f.name] = id;
    } else if (f.type === "enum") {
      if (f.options?.includes(v)) filtros[f.name] = v;
    } else if (f.type === "date") {
      if (fechaValida(v)) filtros[f.name] = v;
    } else {
      filtros[f.name] = v.slice(0, 100);
    }
  }
  const sortRaw = typeof qy.sort === "string" ? qy.sort : "";
  const sortable = sortRaw === "id" || e.fields.some((f) => f.name === sortRaw && f.type !== "multiselect_fk");
  const page = Math.max(1, Math.min(100000, Number.parseInt(String(qy.page ?? "1"), 10) || 1));
  let perPage = Number.parseInt(String(qy.perPage ?? qy.per_page ?? PER_PAGE_DEFAULT), 10) || PER_PAGE_DEFAULT;
  perPage = Math.max(1, Math.min(100, perPage));
  return {
    q: searchText(qy.q),
    filtros,
    sort: sortable ? sortRaw : null,
    dir: qy.dir === "desc" ? "desc" : "asc",
    page: paginar ? page : 1,
    perPage: paginar ? perPage : 0,
  };
};

const EVENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const parseEdicionInput = (body: any): EdicionInput => {
  const b = body && typeof body === "object" ? body : {};
  const errors: string[] = [];
  const nombre = typeof b.nombre === "string" ? b.nombre.trim() : "";
  if (!nombre) errors.push("El nombre de la edición es obligatorio.");
  else if (nombre.length > 120) errors.push("El nombre puede tener hasta 120 caracteres.");
  const anio = Number.parseInt(String(b.anio ?? ""), 10);
  if (!Number.isInteger(anio) || anio < 2000 || anio > 2100 || !/^\d{4}$/.test(String(b.anio ?? "").trim())) {
    errors.push("El año no es válido.");
  }
  const fechaRaw = typeof b.fecha_evento === "string" ? b.fecha_evento.trim() : "";
  if (fechaRaw && !fechaValida(fechaRaw)) errors.push("La fecha del evento no es válida.");
  const ev = typeof b.event_id === "string" ? b.event_id.trim() : "";
  if (ev && !EVENT_ID_RE.test(ev)) errors.push("El evento vinculado no es válido.");
  let cotizacion_dolar: number | null | undefined;
  if (b.cotizacion_dolar !== undefined) {
    const raw = b.cotizacion_dolar === null ? "" : String(b.cotizacion_dolar).trim();
    if (raw === "") cotizacion_dolar = null;
    else {
      const v = parseDecimal(raw, true);
      if (!Number.isFinite(v) || v < 0 || v > 1e9) errors.push("La cotización del dólar de la edición no es válida.");
      else cotizacion_dolar = v > 0 ? Math.round(v * 100) / 100 : null;
    }
  }
  if (errors.length) throw new UcdayInputError(errors);
  const out: EdicionInput = { nombre, anio, fecha_evento: fechaRaw || null, event_id: ev ? ev.toLowerCase() : null };
  if (cotizacion_dolar !== undefined) out.cotizacion_dolar = cotizacion_dolar;
  return out;
};

const siVerdadero = (v: unknown) => v === true || v === "1" || v === "true" || v === 1;

/** copiar: {catalogos, empresas, staff}. Sin `copiar` (panel de E1): con copiarDe se copian los catálogos. */
export const parseCopiaNueva = (body: any): CopiaNueva => {
  const c = body?.copiar;
  if (!c || typeof c !== "object") return { catalogos: true, empresas: false, staff: false };
  return { catalogos: siVerdadero(c.catalogos), empresas: siVerdadero(c.empresas), staff: siVerdadero(c.staff) };
};

/** Fila lista para el panel: logo con enlace firmado (nunca la ruta en disco). */
const conLogo = (secret: string, r: any, nowMs: number) => {
  if (!("logo_archivo" in r)) return r;
  const { logo_archivo, logo_nombre, ...rest } = r;
  if (!logo_archivo || !nombreEnDiscoValido("logo", logo_archivo)) return { ...rest, logo: null };
  const enl = crearEnlace(secret, "logo", r.id, logo_archivo, nowMs);
  return { ...rest, logo: { url: urlEnlace("logo", r.id, enl), nombre: logo_nombre || logo_archivo } };
};

/** Valor plano para exportar (export_value de PHP). */
export const valorExport = (f: Campo, r: any): string => {
  const v = r[f.name];
  switch (f.type) {
    case "money":
    case "money_usd":
      return formatoMonto(v);
    case "date":
      return v ? formatoFecha(v) : "";
    case "bool":
      return v ? "Sí" : "No";
    case "fk":
      return v ? String(r[`${f.name}_label`] ?? "") : "";
    case "multiselect_fk":
      return (r[`${f.name}_labels`] ?? []).join(", ");
    case "image":
      return r.logo?.nombre ?? r.logo_nombre ?? "";
    case "int":
      return String(v ?? 0);
    default:
      return v === null || v === undefined ? "" : String(v);
  }
};

const hoyArchivo = (now = new Date()) => new Date(now.getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10);

export type UcdayServiceOpts = { secret: string; httpGetJson: HttpGetJson; now?: () => number };

export const UcdayService = (repo: IUcdayRepository, archivos: IUcdayArchivosPort, opts: UcdayServiceOpts) => {
  const now = () => (opts.now ? opts.now() : Date.now());

  const edicion = async (raw: unknown): Promise<Edicion> => {
    const id = toId(raw);
    const ed = id === null ? null : await repo.getEdicion(id);
    if (!ed) throw notFound("La edición no existe.");
    return ed;
  };
  const entidad = (raw: unknown): Entidad => {
    const e = entidadDe(raw);
    if (!e) throw notFound("Módulo no encontrado.");
    return e;
  };
  const rowId = (raw: unknown) => {
    const id = toId(raw);
    if (id === null) throw notFound();
    return id;
  };

  /** FK y equipo: cada id elegido tiene que existir en la MISMA edición (sin IDOR entre ediciones). */
  const validarRefs = async (e: Entidad, ed: number, d: DatosEntidad) => {
    const errors: string[] = [];
    for (const f of e.fields) {
      if (f.type === "fk" && d.columnas[f.name] !== null && d.columnas[f.name] !== undefined) {
        const id = d.columnas[f.name] as number;
        const ok = await repo.idsEnEdicion(f.rel as EntidadKey, ed, [id]);
        if (!ok.length) errors.push(`«${f.label}»: el registro elegido no existe en esta edición.`);
      }
      if (f.type === "multiselect_fk" && d.multi[f.name]?.length) {
        const ids = d.multi[f.name];
        const ok = await repo.idsEnEdicion(f.rel as EntidadKey, ed, ids);
        if (ok.length !== ids.length) errors.push(`«${f.label}»: alguna persona elegida no existe en esta edición.`);
      }
    }
    if (errors.length) throw invalidRef(errors.join(" "));
  };

  const guardarLogo = async (file: ImagenSubida | undefined): Promise<LogoRef | undefined> => {
    if (!file) return undefined;
    const img = validarImagen(file, "Logo");
    const archivo = nombreAleatorio("logo", img.ext);
    try {
      await archivos.guardar("logo", archivo, img.buffer);
    } catch (e) {
      console.error("[ucday] no se pudo guardar el logo", e);
      throw new CodedError(ERROR_CODES.UDY_STORAGE, "«Logo»: no se pudo guardar la imagen.", 500);
    }
    return { archivo, nombre: img.nombreOriginal };
  };

  const getConfigDolar = async (): Promise<DolarConfig> => (await repo.getConfig(DOLAR_CLAVES)) as DolarConfig;

  const refrescarDolar = async () => {
    const c = await getConfigDolar();
    const est = estadoDolar(c, now());
    // Se registra el intento ANTES de consultar (enfriamiento de 10 minutos aunque falle).
    await repo.setConfig({ dolar_ultimo_intento: new Date(now()).toISOString() });
    const r = await consultarDolar(est.tipo, opts.httpGetJson);
    if (!r) {
      throw new CodedError(
        ERROR_CODES.UDY_DOLAR,
        "No se pudo consultar la cotización en este momento. Probá de nuevo en unos minutos.",
        503,
      );
    }
    const actualizado = new Date(now()).toISOString();
    await repo.setConfig({ cotizacion_dolar: String(r.valor), dolar_actualizado: actualizado });
    return { valor: r.valor, fuente: r.fuente, actualizado };
  };

  /**
   * Copia filas (contactos) de `desde` a `hacia`. Solo escribe en `hacia`. Salta las que ya están
   * (misma raíz u mismo nombre normalizado). Logos: se duplica el archivo (cada fila tiene el suyo).
   */
  const copiarFilas = async (ent: EntidadCopiable, desde: number, hacia: number, ids: number[] | null) => {
    const { fuente, destino } = await repo.filasParaCopiar(ent, desde, hacia, ids);
    const plan = planCopia(fuente, destino);
    const items: Array<{ fila: FilaFuente; logo: LogoRef | null }> = [];
    const nuevos: string[] = [];
    try {
      for (const fila of plan.copiar) {
        let logo: LogoRef | null = null;
        const arch = typeof fila.logo_archivo === "string" ? fila.logo_archivo : null;
        if (ent === "empresas" && arch && nombreEnDiscoValido("logo", arch)) {
          const f = await archivos.ubicar("logo", arch);
          if (f && f.size <= 5 * 1024 * 1024) {
            const ext = arch.split(".").pop() as string;
            const nuevo = nombreAleatorio("logo", ext);
            await archivos.guardar("logo", nuevo, await archivos.leer("logo", arch));
            nuevos.push(nuevo);
            logo = { archivo: nuevo, nombre: typeof fila.logo_nombre === "string" && fila.logo_nombre ? fila.logo_nombre : arch };
          }
        }
        items.push({ fila, logo });
      }
      const r = items.length ? await repo.insertarCopias(ent, hacia, items) : { insertadas: [], omitidas: [] };
      // Logos de las que a último momento resultaron duplicadas: se borran.
      const omit = new Set(r.omitidas);
      for (const it of items) if (it.logo && omit.has(it.fila.id)) await archivos.borrar("logo", it.logo.archivo);
      return { copiadas: r.insertadas.length, omitidas: plan.omitidas.length + r.omitidas.length };
    } catch (err) {
      for (const n of nuevos) await archivos.borrar("logo", n);
      throw err;
    }
  };

  const service = {
    meta: () => ({ entidades: metaPublica(), perPage: PER_PAGE_DEFAULT }),

    /* ---------- Ediciones ---------- */
    listEdiciones: () => repo.listEdiciones(),
    getEdicion: (raw: unknown) => edicion(raw),
    /**
     * Nueva edición. Con copiarDe se traen de esa edición: catálogos (niveles, tipos de stand, áreas,
     * columnas de tareas), empresas como contactos y/o staff (ver domain/copias.ts). Si la copia de
     * empresas o staff falla, la edición recién creada se borra (no queda a medias).
     */
    async createEdicion(body: any) {
      const d = parseEdicionInput(body);
      if (d.event_id && !(await repo.eventoExiste(d.event_id))) throw invalidRef("El evento vinculado no existe.");
      let copiarDe: number | null = null;
      if (body?.copiarDe !== undefined && body?.copiarDe !== null && body?.copiarDe !== "") {
        copiarDe = (await edicion(body.copiarDe)).id;
      }
      const copia = parseCopiaNueva(body);
      const id = await repo.createEdicion(d, copiarDe && copia.catalogos ? copiarDe : null);
      const copiado: Record<string, { copiadas: number; omitidas: number }> = {};
      if (copiarDe) {
        try {
          for (const ent of ["empresas", "staff"] as const) {
            if (copia[ent]) copiado[ent] = await copiarFilas(ent, copiarDe, id, null);
          }
        } catch (err) {
          console.error("[ucday] nueva edición: falló la copia, se deshace", err);
          // Los logos ya duplicados de lo que sí se copió se borran con la edición.
          const ya = await repo.list(ENTIDADES.empresas, id, parseFiltros(ENTIDADES.empresas, {}, false)).catch(() => ({ rows: [] as any[] }));
          for (const r of ya.rows) if (r.logo_archivo) await archivos.borrar("logo", r.logo_archivo);
          await repo.deleteEdicion(id).catch(() => undefined);
          throw err;
        }
      }
      const ed = await repo.getEdicion(id);
      return ed ? { ...ed, copiado } : ed;
    },
    async updateEdicion(raw: unknown, body: any) {
      const ed = await edicion(raw);
      const d = parseEdicionInput(body);
      if (d.event_id && d.event_id !== ed.event_id && !(await repo.eventoExiste(d.event_id))) {
        throw invalidRef("El evento vinculado no existe.");
      }
      await repo.updateEdicion(ed.id, d);
      return repo.getEdicion(ed.id);
    },
    async deleteEdicion(raw: unknown) {
      const ed = await edicion(raw);
      if ((await repo.contarDatosEdicion(ed.id)) > 0) {
        throw new CodedError(
          ERROR_CODES.UDY_IN_USE,
          "La edición tiene empresas, ingresos, egresos, staff o asistentes cargados: no se puede borrar.",
          409,
        );
      }
      await repo.deleteEdicion(ed.id);
      return { id: ed.id };
    },

    /* ---------- CRUD ---------- */
    async list(rawEd: unknown, rawE: unknown, query: any) {
      const ed = await edicion(rawEd);
      const e = entidad(rawE);
      const f = parseFiltros(e, query);
      const { rows, total } = await repo.list(e, ed.id, f);
      return {
        rows: rows.map((r) => conLogo(opts.secret, r, now())),
        pagination: { total, page: f.page, per_page: f.perPage, pages: Math.max(1, Math.ceil(total / f.perPage)) },
      };
    },
    async get(rawEd: unknown, rawE: unknown, rawId: unknown) {
      const ed = await edicion(rawEd);
      const e = entidad(rawE);
      const r = await repo.get(e, ed.id, rowId(rawId));
      if (!r) throw notFound();
      return conLogo(opts.secret, r, now());
    },
    async create(rawEd: unknown, rawE: unknown, body: any, files: { logo?: ImagenSubida } = {}) {
      const ed = await edicion(rawEd);
      const e = entidad(rawE);
      const d = parseEntidad(e, body);
      await validarRefs(e, ed.id, d);
      // La imagen se procesa solo si los datos están bien (no quedan huérfanas).
      const logo = e.key === "empresas" ? await guardarLogo(files.logo) : undefined;
      try {
        const id = await repo.create(e, ed.id, d, logo ?? null);
        return service.get(ed.id, e.key, id);
      } catch (err) {
        if (logo) await archivos.borrar("logo", logo.archivo);
        throw err;
      }
    },
    async update(rawEd: unknown, rawE: unknown, rawId: unknown, body: any, files: { logo?: ImagenSubida } = {}) {
      const ed = await edicion(rawEd);
      const e = entidad(rawE);
      const id = rowId(rawId);
      const d = parseEntidad(e, body);
      if (!(await repo.get(e, ed.id, id))) throw notFound();
      await validarRefs(e, ed.id, d);
      let logo: LogoRef | null | undefined;
      if (e.key === "empresas") {
        const quitar = body?.logo_remove === true || body?.logo_remove === "1" || body?.logo_remove === "true";
        logo = await guardarLogo(files.logo);
        if (logo === undefined && quitar) logo = null;
      }
      let res;
      try {
        res = await repo.update(e, ed.id, id, d, logo);
      } catch (err) {
        if (logo) await archivos.borrar("logo", logo.archivo);
        throw err;
      }
      if (!res) {
        if (logo) await archivos.borrar("logo", logo.archivo);
        throw notFound();
      }
      // El logo anterior se borra recién cuando el nuevo quedó guardado (o si se pidió quitarlo).
      if (logo !== undefined && res.logoAnterior) await archivos.borrar("logo", res.logoAnterior);
      return service.get(ed.id, e.key, id);
    },
    async remove(rawEd: unknown, rawE: unknown, rawId: unknown) {
      const ed = await edicion(rawEd);
      const e = entidad(rawE);
      const id = rowId(rawId);
      const r = await repo.remove(e, ed.id, id);
      if (!r) throw notFound();
      // A diferencia del sistema viejo (bug 23), el logo de una empresa borrada se borra del disco.
      if (r.logo) await archivos.borrar("logo", r.logo);
      return { id };
    },

    async opciones(rawEd: unknown, query: any) {
      const ed = await edicion(rawEd);
      return repo.opciones(ed.id, toId(query?.excluirEmpresa));
    },
    async sugerencias(rawEd: unknown, rawE: unknown, rawCampo: unknown) {
      const ed = await edicion(rawEd);
      const e = entidad(rawE);
      const f = e.fields.find((x) => x.name === rawCampo && x.filter && (x.type === "text" || x.type === "textarea"));
      if (!f) return [];
      return repo.sugerencias(e, ed.id, f.name);
    },

    /* ---------- Export / plantilla / import ---------- */
    async exportar(rawEd: unknown, rawE: unknown, query: any) {
      const ed = await edicion(rawEd);
      const e = entidad(rawE);
      // "todo" (como el sistema viejo) o lo filtrado (bug 18): con ?filtrado=1 respeta q/f_*/sort.
      const f = query?.filtrado === "1" ? parseFiltros(e, query, false) : { ...parseFiltros(e, {}, false) };
      const { rows } = await repo.list(e, ed.id, f);
      const campos = camposExport(e);
      return {
        nombre: `${e.key}_${hoyArchivo(new Date(now()))}`,
        hoja: "Datos",
        headers: campos.map((c) => c.label),
        filas: rows.map((r) => campos.map((c) => valorExport(c, r))),
      };
    },
    plantilla(rawE: unknown) {
      const e = entidad(rawE);
      if (!e.importable) throw notFound("Plantilla no disponible para este módulo.");
      return { nombre: `plantilla_${e.key}`, hoja: "Datos", headers: camposImport(e).map((c) => c.label) };
    },
    async importar(rawEd: unknown, rawE: unknown, body: any) {
      const ed = await edicion(rawEd);
      const e = entidad(rawE);
      if (!e.importable) throw notFound("Importación no disponible para este módulo.");
      const filas = body?.filas;
      if (!Array.isArray(filas)) throw importError("No se recibió el archivo o hubo un error en la subida.");
      if (filas.length < 2) throw importError("El archivo no tiene filas de datos.");
      if (filas.length - 1 > IMPORT_MAX_FILAS) throw importError(`El archivo tiene más de ${IMPORT_MAX_FILAS} filas.`);
      for (const fila of filas) {
        if (!Array.isArray(fila) || fila.length > IMPORT_MAX_COLUMNAS) throw importError("El archivo no tiene un formato válido.");
        for (const c of fila) {
          if (c !== null && typeof c !== "string" && typeof c !== "number" && typeof c !== "boolean") {
            throw importError("El archivo no tiene un formato válido.");
          }
          if (typeof c === "string" && c.length > IMPORT_MAX_CELDA) throw importError("El archivo tiene celdas demasiado largas.");
        }
      }
      const campos = camposImport(e);
      const header = filas[0] as unknown[];
      const colMap = new Map<number, Campo>();
      header.forEach((h, i) => {
        const nh = normHeader(h);
        const f = campos.find((c) => nh !== "" && (nh === normHeader(c.label) || nh === normHeader(c.name)));
        if (f && ![...colMap.values()].includes(f)) colMap.set(i, f);
      });
      if (!colMap.size) throw importError("No reconocí ninguna columna. Descargá la plantilla y respetá los encabezados.");

      // FK por nombre (normalizado) dentro de la edición.
      const fkMaps = new Map<string, Map<string, number>>();
      for (const f of colMap.values()) {
        if (f.type !== "fk") continue;
        const m = new Map<string, number>();
        for (const r of await repo.idsPorNombre(f.rel as EntidadKey, ed.id)) if (!m.has(normHeader(r.label))) m.set(normHeader(r.label), r.id);
        fkMaps.set(f.name, m);
      }
      const existentes = new Set((await repo.idsPorNombre(e.key, ed.id)).map((r) => normHeader(r.label)));

      let ok = 0;
      let omitidas = 0;
      let fkDesconocido = 0;
      let duplicadas = 0;
      const errores: string[] = [];
      const fallo = (n: number, msg: string) => {
        omitidas++;
        if (errores.length < 5) errores.push(`Fila ${n + 1}: ${msg}`);
      };
      for (let n = 1; n < filas.length; n++) {
        const fila = filas[n] as unknown[];
        if (fila.every((c) => String(c ?? "").trim() === "")) continue;
        const input: Record<string, unknown> = {};
        let err: string | null = null;
        for (const [i, f] of colMap) {
          let val: unknown = fila[i] ?? "";
          if (typeof val === "string") val = val.trim().replace(/^'(?=[=+\-@\t\r])/, "");
          if (f.type === "fk") {
            const s = String(val ?? "").trim();
            if (!s) input[f.name] = null;
            else {
              const found = fkMaps.get(f.name)?.get(normHeader(s));
              if (found === undefined) fkDesconocido++;
              input[f.name] = found ?? null;
            }
            continue;
          }
          if (f.type === "date" && String(val).trim() !== "") {
            const d = normalizarFecha(val);
            if (!d) {
              err = `La fecha de «${f.label}» no es válida.`;
              break;
            }
            val = d;
          }
          if ((f.type === "money" || f.type === "money_usd") && typeof val === "number") val = String(val);
          input[f.name] = val;
        }
        if (err) {
          fallo(n, err);
          continue;
        }
        let d: DatosEntidad;
        try {
          d = parseEntidad(e, input);
        } catch (x) {
          fallo(n, x instanceof UcdayInputError ? x.errors[0] : "datos inválidos.");
          continue;
        }
        try {
          await repo.create(e, ed.id, d, null);
          ok++;
          const etiqueta = normHeader(d.columnas[e.labelCol]);
          if (existentes.has(etiqueta)) duplicadas++;
          existentes.add(etiqueta);
        } catch (x) {
          console.error("[ucday] import: fila", n + 1, x);
          fallo(n, "no se pudo guardar.");
        }
      }
      let msg = `Importación finalizada: ${ok} registro${ok === 1 ? "" : "s"} agregado${ok === 1 ? "" : "s"}.`;
      if (omitidas) msg += ` ${omitidas} fila${omitidas === 1 ? "" : "s"} omitida${omitidas === 1 ? "" : "s"}.`;
      if (fkDesconocido) msg += ` ${fkDesconocido} con una relación (ej.: Área) que no se encontró por nombre (quedó vacía).`;
      if (duplicadas) msg += ` Ojo: ${duplicadas} ya existía${duplicadas === 1 ? "" : "n"} con el mismo nombre (se agregaron igual).`;
      return { ok, omitidas, fkDesconocido, duplicadas, errores, mensaje: msg, tipo: ok ? "success" : "warning" };
    },

    /* ---------- Multi-edición: traer de otra edición y comparativo ---------- */
    /** Filas de otra edición para elegir; `ya_esta` = ya existe en esta (no se vuelve a copiar). */
    async candidatosCopia(rawEd: unknown, rawE: unknown, query: any) {
      const ed = await edicion(rawEd);
      const ent = entidadCopiable(rawE);
      if (!ent) throw notFound("Módulo no encontrado.");
      const desde = await edicion(query?.desde);
      if (desde.id === ed.id) throw invalidRef("Elegí otra edición.");
      const { fuente, destino } = await repo.filasParaCopiar(ent, desde.id, ed.id, null);
      const { omitidas } = planCopia(fuente, destino);
      const ya = new Set(omitidas.map((f) => f.id));
      const qq = searchText(query?.q)?.toLowerCase() ?? null;
      const rows = fuente
        .filter((f) => !qq || String(f.nombre).toLowerCase().includes(qq))
        .map((f) => ({
          id: f.id,
          nombre: f.nombre,
          detalle:
            ent === "empresas"
              ? [f.responsable, f.telefono, f.web || f.instagram].filter((x) => typeof x === "string" && x.trim()).join(" · ")
              : [f.contacto, f.es_voluntario ? "Voluntario" : ""].filter((x) => typeof x === "string" && x.trim()).join(" · "),
          ya_esta: ya.has(f.id),
        }));
      return { desde: { id: desde.id, nombre: desde.nombre }, rows };
    },
    async traer(rawEd: unknown, rawE: unknown, body: any) {
      const ed = await edicion(rawEd);
      const ent = entidadCopiable(rawE);
      if (!ent) throw notFound("Módulo no encontrado.");
      const desde = await edicion(body?.desde);
      if (desde.id === ed.id) throw invalidRef("Elegí otra edición.");
      let ids: number[] | null = null;
      if (!siVerdadero(body?.todos)) {
        ids = parseIds(body?.ids);
        if (!ids || !ids.length) throw new UcdayInputError(["Elegí al menos un registro."]);
      }
      const r = await copiarFilas(ent, desde.id, ed.id, ids);
      const n = r.copiadas;
      let mensaje = `${n} ${n === 1 ? "registro copiado" : "registros copiados"} de ${desde.nombre}.`;
      if (r.omitidas) mensaje += ` ${r.omitidas} ya ${r.omitidas === 1 ? "estaba" : "estaban"} en esta edición (no se duplicaron).`;
      return { ...r, mensaje };
    },
    async comparativo() {
      const datos = await repo.datosComparativo();
      const dolar = estadoDolar(await getConfigDolar(), now());
      return calcularComparativo(datos, dolar.valor);
    },

    /* ---------- Dashboard ---------- */
    async dashboard(rawEd: unknown) {
      const ed = await edicion(rawEd);
      const datos = await repo.dashboard(ed.id);
      const dolar = estadoDolar(await getConfigDolar(), now());
      return calcularDashboard(ed, datos, dolar.valor);
    },

    /* ---------- Dólar (global) ---------- */
    async dolar(): Promise<DolarEstado> {
      return estadoDolar(await getConfigDolar(), now());
    },
    /** Ajustes: modo, tipo y (manual) valor. En auto consulta la API en el momento. */
    async guardarDolar(body: any) {
      const b = body && typeof body === "object" ? body : {};
      const modo = b.modo === "auto" ? "auto" : "manual";
      const tipo = tipoValido(b.tipo);
      if (modo === "manual") {
        const raw = b.cotizacion === undefined || b.cotizacion === null ? "" : String(b.cotizacion).trim();
        const v = raw === "" ? 0 : parseDecimal(raw, true);
        if (!Number.isFinite(v) || v > 1e9) throw new UcdayInputError(["La cotización no es válida."]);
        await repo.setConfig({ dolar_modo: modo, dolar_tipo: tipo, cotizacion_dolar: String(Math.max(0, Math.round(v * 100) / 100)), dolar_actualizado: "" });
        return { estado: await service.dolar(), refresco: null };
      }
      await repo.setConfig({ dolar_modo: modo, dolar_tipo: tipo });
      let refresco: { ok: boolean; valor?: number; fuente?: string; error?: string };
      try {
        refresco = { ok: true, ...(await refrescarDolar()) };
      } catch (e) {
        refresco = { ok: false, error: (e as Error).message };
      }
      return { estado: await service.dolar(), refresco };
    },
    async refrescarDolar() {
      const est = await service.dolar();
      if (est.modo !== "auto") {
        throw new CodedError(ERROR_CODES.UDY_DOLAR, "La cotización está en modo manual. Podés pasarla a automática en Ajustes.", 409);
      }
      return refrescarDolar();
    },

    /* ---------- Logos ---------- */
    async enlaceLogo(rawEd: unknown, rawId: unknown) {
      const ed = await edicion(rawEd);
      const r = await repo.get(ENTIDADES.empresas, ed.id, rowId(rawId));
      if (!r || !r.logo_archivo || !nombreEnDiscoValido("logo", r.logo_archivo)) throw notFound("La empresa no tiene logo.");
      const enl = crearEnlace(opts.secret, "logo", r.id, r.logo_archivo, now());
      return { url: urlEnlace("logo", r.id, enl), nombre: r.logo_nombre || r.logo_archivo, expiresAt: new Date(enl.exp * 1000).toISOString() };
    },
    /** Sirve un logo con enlace firmado (la firma es la autorización). */
    async servirArchivo(rawTipo: unknown, rawId: unknown, rawExp: unknown, rawSig: unknown): Promise<ArchivoServido> {
      const invalido = () => new CodedError(ERROR_CODES.UDY_LINK_INVALID, "El enlace venció o no es válido. Volvé a abrir la imagen desde el panel.", 403);
      if (rawTipo !== "logo") throw notFound("Archivo no encontrado.");
      const id = toId(rawId);
      const exp = Number(rawExp);
      if (id === null || !/^\d{1,12}$/.test(String(rawExp ?? ""))) throw invalido();
      const a = await repo.logoDe(id);
      if (!a?.archivo || !nombreEnDiscoValido("logo", a.archivo)) throw invalido();
      if (!enlaceValido(opts.secret, "logo", id, a.archivo, exp, String(rawSig ?? ""), now())) throw invalido();
      const f = await archivos.ubicar("logo", a.archivo);
      if (!f) throw notFound("Archivo no encontrado.");
      const ext = a.archivo.split(".").pop() as string;
      return {
        path: f.path,
        headers: {
          "Content-Type": IMAGEN_CONTENT_TYPES[ext] ?? "application/octet-stream",
          "Content-Length": String(f.size),
          "Content-Disposition": contentDisposition("inline", a.nombre || a.archivo),
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "Cache-Control": "private, max-age=300",
          "Referrer-Policy": "no-referrer",
        },
      };
    },
  };
  return service;
};

export type IUcdayService = ReturnType<typeof UcdayService>;
