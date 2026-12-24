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

export type StaffRow = {
  id: number;
  nombreApellido: string;
  telefono: string;
  email: string | null;
  fechaNacimiento: string | null;
  estado: "activo" | "inactivo";
  areas: Array<{ id: number; nombre: string }>;
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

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
  listStaff(query: unknown): Promise<StaffRow[]>;
  getStaff(id: unknown): Promise<StaffRow>;
  createStaff(body: unknown): Promise<StaffRow>;
  updateStaff(id: unknown, body: unknown): Promise<StaffRow>;
  deleteStaff(id: unknown): Promise<{ id: number }>;
  listAreas(query: unknown): Promise<AreaRow[]>;
  getArea(id: unknown): Promise<AreaRow>;
  createArea(body: unknown): Promise<AreaRow>;
  updateArea(id: unknown, body: unknown): Promise<AreaRow>;
  deleteArea(id: unknown): Promise<{ id: number }>;
}

export const GestionService = (repo: IGestionRepository, now: () => Date = () => new Date()): IGestionService => {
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
    listStaff: (query) => repo.listStaff(parseStaffFilters(query)),
    async getStaff(id) {
      const row = await repo.getStaff(routeId(id));
      if (!row) throw notFound();
      return row;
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
