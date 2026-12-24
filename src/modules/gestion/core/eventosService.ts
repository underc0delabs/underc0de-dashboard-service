import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { hoyAr } from "./domain/e3Input.js";
import {
  cumpleEn,
  parseEventoAdmin,
  parseEventoFilters,
  parseEventoInterno,
  parseEventoPublico,
  parseMes,
  type EventoFilters,
  type EventoInterno,
  type EventoPublico,
} from "./domain/eventosInput.js";

/**
 * Eventos fusionados vistos desde la gestión (antes eventos.php), el calendario (calendario.php)
 * y el tablero (dashboard.php). Un solo evento (tabla Events) con:
 * - campos públicos (los que ve la app si está publicado);
 * - campos internos: notas internas, staff, merchandising (Stand) y speakers (Charla).
 *
 * Permisos (actorRole en minúscula):
 * - admin: todo, incluido "Visible en la app", la foto y las notas para la app.
 * - gestionadmin / gestion: crean eventos SIN publicar; editan los datos internos de cualquier
 *   evento; los datos públicos solo de eventos no publicados; borran solo eventos de gestión no
 *   publicados. Nunca publican ni despublican (eso es de Admin y Editor, desde la app).
 */

export type Persona = { id: number; nombreApellido: string };
export type Producto = { id: number; producto: string };

export type EventoRow = {
  id: string;
  title: string | null;
  eventType: string | null;
  description: string | null;
  startDate: string | null;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  place: string | null;
  modality: string | null;
  notes: string | null;
  internalNotes: string | null;
  imageUrl: string | null;
  visibleInApp: boolean;
  origen: "app" | "gestion";
  staff: Persona[];
  merchandising: Producto[];
  speakers: Persona[];
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

export type Permisos = { editarPublico: boolean; publicar: boolean; imagen: boolean; borrar: boolean };
export type EventoDto = EventoRow & { permisos: Permisos };

/** Lo que guarda el repositorio (undefined = no tocar). */
export type EventoSave = {
  publico?: EventoPublico;
  interno: EventoInterno;
  notes?: string | null;
  visibleInApp?: boolean;
  imageUrl?: string | null;
  /** Solo en el alta. */
  origen?: "gestion";
};

export type Opcion = { id: number; text: string };

export type CalendarioRaw = {
  eventos: EventoRow[];
  staff: Array<{ nombreApellido: string; fechaNacimiento: string }>;
  publicaciones: Array<{ id: number; titulo: string; descripcion: string | null; medios: string[]; estado: string; fechaPublicacion: string }>;
};

export type DashboardRaw = {
  staffActivo: number;
  speakers: number;
  empresas: { total: number; contactadas: number; donantes: number };
  ingresoDonaciones: number;
  pasantes: { total: number; trabajo: number; profesional: number; solidaria: number };
  pasantias: { programadas: number; enCurso: number; finalizadas: number };
  eventosProximos: number;
  eventosPorTipo: Array<{ eventType: string | null; total: number }>;
  eventosPorMes: Array<{ mes: string; eventType: string | null; total: number }>;
  staffPorArea: Array<{ nombre: string; total: number }>;
  sinArea: number;
  nacimientos: Array<{ nombreApellido: string; fechaNacimiento: string }>;
  publicacionesDelMes: Array<{ id: number; titulo: string; medios: string[]; estado: string; fechaPublicacion: string }>;
  proximosEventos: Array<Pick<EventoRow, "id" | "title" | "eventType" | "startDate" | "endDate" | "startTime" | "visibleInApp">>;
  pasantiasEnCurso: Array<{ id: number; pasante: string; empresa: string; fechaInicio: string; tieneSeguro: boolean }>;
};

export interface IGestionEventosRepository {
  listEventos(f: EventoFilters, hoy: string): Promise<EventoRow[]>;
  getEvento(id: string): Promise<EventoRow | null>;
  /** Alta (id null) o edición y reemplazo de las asignaciones, en una transacción. Devuelve el id o null si no existe. */
  saveEvento(id: string | null, data: EventoSave): Promise<string | null>;
  /** Baja lógica (deletedAt, como el resto de los eventos de la app). */
  deleteEvento(id: string): Promise<boolean>;
  existentes(tabla: "staff" | "merchandising" | "speakers", ids: number[]): Promise<number[]>;
  opciones(): Promise<{ staff: Opcion[]; merchandising: Opcion[]; speakers: Opcion[] }>;
  calendario(desde: string, hasta: string): Promise<CalendarioRaw>;
  /** desdeVentana/hastaVentana: primer día del mes actual y del mes 6 meses después (exclusivo). */
  dashboard(hoy: string, finMes: string, desdeVentana: string, hastaVentana: string): Promise<DashboardRaw>;
}

export type ImagenSubida = { originalname: string; mimetype: string; size: number; buffer: Buffer };
export type GuardarImagen = (file: ImagenSubida) => Promise<string>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const notFound = () => new CodedError(ERROR_CODES.GEV_NOT_FOUND, "No se encontró el evento.", 404);
const locked = (msg: string) => new CodedError(ERROR_CODES.GEV_LOCKED, msg, 403);
const badRef = (msg: string) => new CodedError(ERROR_CODES.GEV_INVALID_REFERENCE, msg, 400);

const routeId = (v: unknown): string => {
  const s = typeof v === "string" ? v.trim() : "";
  if (!UUID_RE.test(s)) throw notFound();
  return s.toLowerCase();
};

export const permisosDe = (role: string, ev: Pick<EventoRow, "visibleInApp" | "origen">): Permisos => {
  const admin = role === "admin";
  return {
    editarPublico: admin || !ev.visibleInApp,
    publicar: admin,
    imagen: admin,
    borrar: admin || (!ev.visibleInApp && ev.origen === "gestion"),
  };
};

/* ---------- Tablero: cálculos puros ---------- */

const MES_CORTO = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** "2026-12" + n meses → "2027-02". */
export const sumarMeses = (ym: string, n: number): string => {
  const [y, m] = ym.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
};

/** Tipo para los gráficos: stand, talk (Charla), hackathon u "otros". */
export const grupoTipo = (t: string | null | undefined): "stand" | "talk" | "hackathon" | "otros" =>
  t === "stand" || t === "talk" || t === "hackathon" ? t : "otros";

/** Próximos 5 cumpleaños desde hoy (dashboard.php): este año o el que viene. */
export const proximosCumples = (staff: Array<{ nombreApellido: string; fechaNacimiento: string }>, hoy: string, limite = 5) => {
  const anioHoy = Number(hoy.slice(0, 4));
  const out: Array<{ nombre: string; fecha: string; anios: number; esHoy: boolean }> = [];
  for (const s of staff) {
    for (const y of [anioHoy, anioHoy + 1]) {
      const c = cumpleEn(s.fechaNacimiento, y);
      if (c && c.fecha >= hoy) {
        out.push({ nombre: s.nombreApellido, fecha: c.fecha, anios: c.anios, esHoy: c.fecha === hoy });
        break;
      }
    }
  }
  out.sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.nombre.localeCompare(b.nombre)));
  return out.slice(0, limite);
};

export interface IGestionEventosService {
  list(query: unknown, role: string): Promise<EventoDto[]>;
  get(id: unknown, role: string): Promise<EventoDto>;
  create(body: unknown, role: string, image?: ImagenSubida): Promise<EventoDto>;
  update(id: unknown, body: unknown, role: string, image?: ImagenSubida): Promise<EventoDto>;
  remove(id: unknown, role: string): Promise<{ id: string }>;
  opciones(): Promise<{ staff: Opcion[]; merchandising: Opcion[]; speakers: Opcion[] }>;
  calendario(query: unknown): Promise<unknown>;
  dashboard(): Promise<unknown>;
}

export const GestionEventosService = (
  repo: IGestionEventosRepository,
  deps: { guardarImagen: GuardarImagen; imageUrl?: (path: string | null) => string | null; now?: () => Date },
): IGestionEventosService => {
  const now = deps.now ?? (() => new Date());
  const imageUrl = deps.imageUrl ?? ((p: string | null) => p);
  const dto = (row: EventoRow, role: string): EventoDto => ({
    ...row,
    imageUrl: imageUrl(row.imageUrl),
    permisos: permisosDe(role, row),
  });

  const checkRefs = async (interno: EventoInterno) => {
    const check = async (tabla: "staff" | "merchandising" | "speakers", ids: number[], msg: string) => {
      if (!ids.length) return;
      const found = await repo.existentes(tabla, ids);
      if (found.length !== ids.length) throw badRef(msg);
    };
    await check("staff", interno.staffIds, "Alguno de los miembros del staff elegidos ya no existe.");
    await check("merchandising", interno.merchandisingIds, "Alguno de los productos de merchandising elegidos ya no existe.");
    await check("speakers", interno.speakerIds, "Alguno de los speakers elegidos ya no existe.");
  };

  /** Llamar después de checkRefs. */
  const guardar = async (id: string | null, data: EventoSave, role: string) => {
    let savedId: string | null;
    try {
      savedId = await repo.saveEvento(id, data);
    } catch (e) {
      // Un staff/producto/speaker borrado entre la validación y el guardado.
      if ((e as any)?.name === "GestionForeignKeyError") throw badRef("Alguna de las asignaciones elegidas ya no existe.");
      throw e;
    }
    if (savedId === null) throw notFound();
    return dto((await repo.getEvento(savedId)) as EventoRow, role);
  };

  return {
    async list(query, role) {
      const rows = await repo.listEventos(parseEventoFilters(query), hoyAr(now()));
      return rows.map((r) => dto(r, role));
    },

    async get(id, role) {
      const row = await repo.getEvento(routeId(id));
      if (!row) throw notFound();
      return dto(row, role);
    },

    async create(body, role, image) {
      const publico = parseEventoPublico(body);
      const interno = parseEventoInterno(body, publico.eventType);
      const data: EventoSave = { publico, interno, origen: "gestion", visibleInApp: false };
      if (role === "admin") {
        const admin = parseEventoAdmin(body);
        if (admin.notes !== undefined) data.notes = admin.notes;
        if (admin.visibleInApp !== undefined) data.visibleInApp = admin.visibleInApp;
      }
      // Validar todo antes de guardar la foto (no dejar archivos huérfanos por un dato mal).
      await checkRefs(interno);
      if (image && role === "admin") data.imageUrl = await deps.guardarImagen(image);
      return guardar(null, data, role);
    },

    async update(id, body, role, image) {
      const eventId = routeId(id);
      const existing = await repo.getEvento(eventId);
      if (!existing) throw notFound();
      const p = permisosDe(role, existing);
      const publico = p.editarPublico ? parseEventoPublico(body) : undefined;
      const interno = parseEventoInterno(body, publico?.eventType ?? existing.eventType);
      const data: EventoSave = { interno, ...(publico ? { publico } : {}) };
      if (p.publicar) {
        const admin = parseEventoAdmin(body);
        if (admin.notes !== undefined) data.notes = admin.notes;
        if (admin.visibleInApp !== undefined) data.visibleInApp = admin.visibleInApp;
        if (admin.removeImage) data.imageUrl = null;
      }
      await checkRefs(interno);
      if (image && p.imagen) data.imageUrl = await deps.guardarImagen(image);
      return guardar(eventId, data, role);
    },

    async remove(id, role) {
      const eventId = routeId(id);
      const existing = await repo.getEvento(eventId);
      if (!existing) throw notFound();
      if (!permisosDe(role, existing).borrar) {
        throw locked(
          existing.visibleInApp
            ? "El evento está publicado en la app: solo un Admin puede borrarlo."
            : "Este evento se creó desde la sección Eventos de la app: solo un Admin puede borrarlo.",
        );
      }
      if (!(await repo.deleteEvento(eventId))) throw notFound();
      return { id: eventId };
    },

    opciones: () => repo.opciones(),

    async calendario(query) {
      const hoy = hoyAr(now());
      const { mes, desde, hasta } = parseMes((query as any)?.mes, hoy);
      const raw = await repo.calendario(desde, hasta);
      const anio = Number(mes.slice(0, 4));
      const mesNum = mes.slice(5, 7);
      const cumpleanos = raw.staff
        .filter((s) => s.fechaNacimiento?.slice(5, 7) === mesNum)
        .map((s) => {
          const c = cumpleEn(s.fechaNacimiento, anio);
          return c ? { nombre: s.nombreApellido, fecha: c.fecha, anios: c.anios, nacio: s.fechaNacimiento } : null;
        })
        .filter((c): c is NonNullable<typeof c> => c !== null)
        .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.nombre.localeCompare(b.nombre)));
      // Del evento, al calendario va lo necesario para el detalle (sin asignaciones ni notas).
      const eventos = raw.eventos.map((e) => ({
        id: e.id,
        title: e.title,
        eventType: e.eventType,
        description: e.description,
        startDate: e.startDate,
        endDate: e.endDate,
        startTime: e.startTime,
        endTime: e.endTime,
        place: e.place,
        modality: e.modality,
        visibleInApp: e.visibleInApp,
      }));
      return { mes, desde, hasta, hoy, eventos, cumpleanos, publicaciones: raw.publicaciones };
    },

    async dashboard() {
      const hoy = hoyAr(now());
      const mesActual = hoy.slice(0, 7);
      const { hasta: finMes } = parseMes(mesActual, hoy);
      const desdeVentana = `${mesActual}-01`;
      const hastaVentana = `${sumarMeses(mesActual, 6)}-01`;
      const raw = await repo.dashboard(hoy, finMes, desdeVentana, hastaVentana);

      const porTipo = { stand: 0, talk: 0, hackathon: 0, otros: 0 };
      for (const r of raw.eventosPorTipo) porTipo[grupoTipo(r.eventType)] += r.total;

      const meses = Array.from({ length: 6 }, (_, i) => {
        const ym = sumarMeses(mesActual, i);
        return { mes: ym, label: MES_CORTO[Number(ym.slice(5, 7)) - 1], stand: 0, talk: 0, hackathon: 0, otros: 0, total: 0 };
      });
      for (const r of raw.eventosPorMes) {
        const m = meses.find((x) => x.mes === r.mes);
        if (!m) continue;
        m[grupoTipo(r.eventType)] += r.total;
        m.total += r.total;
      }

      const staffPorArea = [...raw.staffPorArea];
      if (raw.sinArea > 0) staffPorArea.push({ nombre: "Sin área", total: raw.sinArea });

      return {
        hoy,
        kpis: {
          staffActivo: raw.staffActivo,
          empresas: raw.empresas.total,
          ingresoDonaciones: raw.ingresoDonaciones,
          pasantes: raw.pasantes.total,
          insercionLaboral: raw.pasantes.trabajo,
          pasantiasEnCurso: raw.pasantias.enCurso,
          eventosProximos: raw.eventosProximos,
          speakers: raw.speakers,
        },
        empresas: raw.empresas,
        pasantes: raw.pasantes,
        pasantias: raw.pasantias,
        eventosPorTipo: porTipo,
        eventosPorMes: meses,
        staffPorArea,
        proximosCumples: proximosCumples(raw.nacimientos, hoy),
        publicacionesDelMes: raw.publicacionesDelMes,
        proximosEventos: raw.proximosEventos,
        pasantiasEnCurso: raw.pasantiasEnCurso,
      };
    },
  };
};
