import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import {
  parseAreaFilters,
  parseAreaInput,
  parseStaffFilters,
  parseStaffInput,
  toId,
  type AreaFilters,
  type AreaInput,
  type StaffFilters,
  type StaffInput,
} from "./domain/gestionInput.js";
import {
  parseBusqueda,
  parseEsStaff,
  parseVinculo,
  sugerir,
  type CandidataMiembro,
  type MiembroResumen,
  type StaffParaSugerir,
  type Sugerencia,
} from "./domain/staffMiembros.js";

export type StaffRow = {
  id: number;
  nombreApellido: string;
  telefono: string;
  email: string | null;
  fechaNacimiento: string | null;
  estado: "activo" | "inactivo";
  areas: Array<{ id: number; nombre: string }>;
  /** Cuenta de la app vinculada. Solo con el permiso de la página de staff (ver withMiembros). */
  usuarioId?: number | null;
  miembro?: MiembroResumen | null;
  /** Solo en el listado, para los que no tienen cuenta vinculada. */
  sugerencias?: Sugerencia[];
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

/** Resultado del buscador de cuentas para vincular (datos mínimos). */
export type MiembroBuscado = MiembroResumen & { staffId: number | null };

/** Resultado de marcar / desmarcar una cuenta como staff desde Usuarios. */
export type StaffDeUsuarioAccion = "creado" | "vinculado" | "reactivado" | "desactivado" | "sin-cambios";
export type StaffDeUsuarioResultado =
  | "usuario-no-existe"
  | { accion: StaffDeUsuarioAccion; staffId: number | null };
export type StaffDeUsuario = { usuarioId: number; esStaff: boolean; staffId: number | null; accion: StaffDeUsuarioAccion };

export type VincularResultado = "ok" | "staff-no-existe" | "usuario-no-existe" | "ya-vinculado";

/** Lecturas de staff: el vínculo con la cuenta de la app solo va con el permiso de la página de staff. */
export type StaffReadOptions = { withMiembros?: boolean };

export type AreaRow = {
  id: number;
  nombre: string;
  encargadoId: number | null;
  encargado: { id: number; nombreApellido: string } | null;
  miembros: number;
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

/** Error de clave foránea de la base (lo traduce el repositorio). */
export class GestionForeignKeyError extends Error {
  constructor() {
    super("foreign key");
    this.name = "GestionForeignKeyError";
  }
}

export interface IGestionRepository {
  listStaff(filters: StaffFilters): Promise<StaffRow[]>;
  getStaff(id: number): Promise<StaffRow | null>;
  /** Alta o edición (id) del miembro y reemplazo de sus áreas, en una transacción. Devuelve el id o null si no existe. */
  saveStaff(id: number | null, data: StaffInput): Promise<number | null>;
  /** true si existía y se borró. Lanza GestionForeignKeyError si tiene registros asociados. */
  deleteStaff(id: number): Promise<boolean>;
  existingAreaIds(ids: number[]): Promise<number[]>;
  staffExists(id: number): Promise<boolean>;
  /** Cuentas que comparten teléfono, email o nombre con estos integrantes, y que no están vinculadas. */
  candidatasMiembro(staff: StaffParaSugerir[]): Promise<CandidataMiembro[]>;
  /** Vincula (o desvincula con null) la cuenta de la app de un integrante. */
  setStaffMiembro(id: number, usuarioId: number | null): Promise<VincularResultado>;
  buscarMiembros(q: string): Promise<MiembroBuscado[]>;
  /**
   * Marca (o desmarca) una cuenta de la app como staff: reactiva su integrante, vincula al que es
   * la misma persona o crea uno nuevo; al desmarcar, lo pasa a inactivo (no borra su historial).
   */
  setStaffDeUsuario(usuarioId: number, esStaff: boolean): Promise<StaffDeUsuarioResultado>;
  listAreas(filters: AreaFilters): Promise<AreaRow[]>;
  getArea(id: number): Promise<AreaRow | null>;
  saveArea(id: number | null, data: AreaInput): Promise<number | null>;
  deleteArea(id: number): Promise<boolean>;
}

const notFound = () => new CodedError(ERROR_CODES.GES_NOT_FOUND, "No se encontró el registro.", 404);
const inUse = () =>
  new CodedError(ERROR_CODES.GES_IN_USE, "No se pudo eliminar: tiene registros asociados.", 409);
const badReference = (msg: string) => new CodedError(ERROR_CODES.GES_INVALID_REFERENCE, msg, 400);

const routeId = (v: unknown): number => {
  const id = toId(v);
  if (id === null) throw notFound();
  return id;
};

export interface IGestionService {
  listStaff(query: unknown, opts?: StaffReadOptions): Promise<StaffRow[]>;
  getStaff(id: unknown, opts?: StaffReadOptions): Promise<StaffRow>;
  vincularMiembro(id: unknown, body: unknown): Promise<StaffRow>;
  buscarMiembros(query: unknown): Promise<MiembroBuscado[]>;
  staffDeUsuario(usuarioId: unknown, body: unknown): Promise<StaffDeUsuario>;
  createStaff(body: unknown): Promise<StaffRow>;
  updateStaff(id: unknown, body: unknown): Promise<StaffRow>;
  deleteStaff(id: unknown): Promise<{ id: number }>;
  listAreas(query: unknown): Promise<AreaRow[]>;
  getArea(id: unknown): Promise<AreaRow>;
  createArea(body: unknown): Promise<AreaRow>;
  updateArea(id: unknown, body: unknown): Promise<AreaRow>;
  deleteArea(id: unknown): Promise<{ id: number }>;
}

/** Sin el vínculo con la app (lectores de otras páginas: áreas, merchandising). */
const sinMiembro = (row: StaffRow): StaffRow => {
  const { usuarioId, miembro, sugerencias, ...rest } = row;
  return rest;
};

export const GestionService = (repo: IGestionRepository, now: () => Date = () => new Date()): IGestionService => {
  const conSugerencias = async (rows: StaffRow[]): Promise<StaffRow[]> => {
    const sinVincular = rows.filter((r) => !r.usuarioId);
    if (!sinVincular.length) return rows;
    const candidatas = await repo.candidatasMiembro(
      sinVincular.map((r) => ({ id: r.id, nombreApellido: r.nombreApellido, telefono: r.telefono, email: r.email })),
    );
    return rows.map((r) => (r.usuarioId ? r : { ...r, sugerencias: sugerir(r, candidatas) }));
  };
  const checkAreas = async (areaIds: number[]) => {
    if (!areaIds.length) return;
    const found = await repo.existingAreaIds(areaIds);
    if (found.length !== areaIds.length) {
      throw badReference("No se pudo guardar. Revisá que las áreas seleccionadas existan.");
    }
  };
  const checkEncargado = async (encargadoId: number | null) => {
    if (encargadoId !== null && !(await repo.staffExists(encargadoId))) {
      throw badReference("El encargado elegido no existe en el staff.");
    }
  };
  const saveStaff = async (id: number | null, body: unknown) => {
    const data = parseStaffInput(body, now());
    await checkAreas(data.areaIds);
    try {
      const savedId = await repo.saveStaff(id, data);
      if (savedId === null) throw notFound();
      return (await repo.getStaff(savedId)) as StaffRow;
    } catch (e) {
      // Un área borrada entre la validación y el guardado.
      if (e instanceof GestionForeignKeyError) {
        throw badReference("No se pudo guardar. Revisá que las áreas seleccionadas existan.");
      }
      throw e;
    }
  };
  const saveArea = async (id: number | null, body: unknown) => {
    const data = parseAreaInput(body);
    await checkEncargado(data.encargadoId);
    try {
      const savedId = await repo.saveArea(id, data);
      if (savedId === null) throw notFound();
      return (await repo.getArea(savedId)) as AreaRow;
    } catch (e) {
      if (e instanceof GestionForeignKeyError) throw badReference("El encargado elegido no existe en el staff.");
      throw e;
    }
  };
  const remove = async (id: number, del: (id: number) => Promise<boolean>) => {
    try {
      if (!(await del(id))) throw notFound();
    } catch (e) {
      if (e instanceof GestionForeignKeyError) throw inUse();
      throw e;
    }
    return { id };
  };

  return {
    async listStaff(query, opts = {}) {
      const rows = await repo.listStaff(parseStaffFilters(query));
      return opts.withMiembros ? conSugerencias(rows) : rows.map(sinMiembro);
    },
    async getStaff(id, opts = {}) {
      const row = await repo.getStaff(routeId(id));
      if (!row) throw notFound();
      return opts.withMiembros ? (await conSugerencias([row]))[0] : sinMiembro(row);
    },
    async vincularMiembro(id, body) {
      const staffId = routeId(id);
      const usuarioId = parseVinculo(body);
      const r = await repo.setStaffMiembro(staffId, usuarioId);
      if (r === "staff-no-existe") throw notFound();
      if (r === "usuario-no-existe") throw badReference("El miembro elegido no existe.");
      if (r === "ya-vinculado") {
        throw new CodedError(ERROR_CODES.GES_MEMBER_TAKEN, "Ese miembro ya está vinculado a otra persona del staff.", 409);
      }
      return (await repo.getStaff(staffId)) as StaffRow;
    },
    async buscarMiembros(query) {
      const q = parseBusqueda(query);
      return q === null ? [] : repo.buscarMiembros(q);
    },
    async staffDeUsuario(usuarioId, body) {
      const id = routeId(usuarioId);
      const esStaff = parseEsStaff(body);
      const r = await repo.setStaffDeUsuario(id, esStaff);
      if (r === "usuario-no-existe") throw notFound();
      return { usuarioId: id, esStaff, staffId: r.staffId, accion: r.accion };
    },
    createStaff: (body) => saveStaff(null, body),
    updateStaff: async (id, body) => saveStaff(routeId(id), body),
    deleteStaff: async (id) => remove(routeId(id), (n) => repo.deleteStaff(n)),
    listAreas: (query) => repo.listAreas(parseAreaFilters(query)),
    async getArea(id) {
      const row = await repo.getArea(routeId(id));
      if (!row) throw notFound();
      return row;
    },
    createArea: (body) => saveArea(null, body),
    updateArea: async (id, body) => saveArea(routeId(id), body),
    deleteArea: async (id) => remove(routeId(id), (n) => repo.deleteArea(n)),
  };
};
