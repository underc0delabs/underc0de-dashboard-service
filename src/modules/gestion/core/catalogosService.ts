import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import {
  parseInstitutoInput,
  parseMerchandisingFilters,
  parseMerchandisingInput,
  parseProveedorFilters,
  parseProveedorInput,
  parseSimpleFilters,
  parseSpeakerFilters,
  parseSpeakerInput,
  parseTipoDonacionInput,
} from "./domain/catalogosInput.js";
import { toId } from "./domain/gestionInput.js";
import { GestionForeignKeyError } from "./gestionService.js";

/**
 * Catálogos de la gestión interna: institutos, tipos de donación, proveedores, speakers y
 * merchandising (antes institutos.php, tipos_donacion.php, proveedores.php, speakers.php y
 * merchandising.php). Mismo CRUD para los cinco; cambian los campos y los filtros.
 */
export const CATALOGOS = ["institutos", "tiposDonacion", "proveedores", "speakers", "merchandising"] as const;
export type Catalogo = (typeof CATALOGOS)[number];

export type CatalogoRow = Record<string, unknown> & { id: number };

/** Sugerencias para los buscadores (valores ya cargados, como opciones() del PHP). */
export type CatalogoSugerencias = Record<string, string[]>;

export interface ICatalogosRepository {
  list(kind: Catalogo, filters: Record<string, unknown>): Promise<CatalogoRow[]>;
  get(kind: Catalogo, id: number): Promise<CatalogoRow | null>;
  insert(kind: Catalogo, data: Record<string, unknown>): Promise<number>;
  /** false si no existe. */
  update(kind: Catalogo, id: number, data: Record<string, unknown>): Promise<boolean>;
  /** false si no existía. Lanza GestionForeignKeyError si tiene registros asociados que lo impiden. */
  remove(kind: Catalogo, id: number): Promise<boolean>;
  suggestions(kind: Catalogo): Promise<CatalogoSugerencias>;
  staffExists(id: number): Promise<boolean>;
}

export interface ICatalogosService {
  list(kind: Catalogo, query: unknown): Promise<CatalogoRow[]>;
  get(kind: Catalogo, id: unknown): Promise<CatalogoRow>;
  create(kind: Catalogo, body: unknown): Promise<CatalogoRow>;
  update(kind: Catalogo, id: unknown, body: unknown): Promise<CatalogoRow>;
  remove(kind: Catalogo, id: unknown): Promise<{ id: number }>;
  suggestions(kind: Catalogo): Promise<CatalogoSugerencias>;
}

const PARSE_INPUT: Record<Catalogo, (body: unknown) => Record<string, unknown>> = {
  institutos: parseInstitutoInput,
  tiposDonacion: parseTipoDonacionInput,
  proveedores: parseProveedorInput,
  speakers: parseSpeakerInput,
  merchandising: parseMerchandisingInput,
};

const PARSE_FILTERS: Record<Catalogo, (query: unknown) => Record<string, unknown>> = {
  institutos: parseSimpleFilters,
  tiposDonacion: parseSimpleFilters,
  proveedores: parseProveedorFilters,
  speakers: parseSpeakerFilters,
  merchandising: parseMerchandisingFilters,
};

const notFound = () => new CodedError(ERROR_CODES.GCA_NOT_FOUND, "No se encontró el registro.", 404);
const inUse = () => new CodedError(ERROR_CODES.GCA_IN_USE, "No se pudo eliminar: tiene registros asociados.", 409);
const badResponsable = () =>
  new CodedError(ERROR_CODES.GCA_INVALID_REFERENCE, "El responsable elegido no existe en el staff.", 400);

const routeId = (v: unknown): number => {
  const id = toId(v);
  if (id === null) throw notFound();
  return id;
};

export const CatalogosService = (repo: ICatalogosRepository): ICatalogosService => {
  const fetch = async (kind: Catalogo, id: number) => {
    const row = await repo.get(kind, id);
    if (!row) throw notFound();
    return row;
  };
  const save = async (kind: Catalogo, id: number | null, body: unknown) => {
    const data = PARSE_INPUT[kind](body);
    if (kind === "merchandising" && data.responsableId !== null && !(await repo.staffExists(data.responsableId as number))) {
      throw badResponsable();
    }
    try {
      let savedId: number;
      if (id === null) savedId = await repo.insert(kind, data);
      else if (await repo.update(kind, id, data)) savedId = id;
      else throw notFound();
      return fetch(kind, savedId);
    } catch (e) {
      // El responsable se borró entre la validación y el guardado.
      if (e instanceof GestionForeignKeyError) throw badResponsable();
      throw e;
    }
  };

  return {
    list: (kind, query) => repo.list(kind, PARSE_FILTERS[kind](query)),
    get: async (kind, id) => fetch(kind, routeId(id)),
    create: (kind, body) => save(kind, null, body),
    update: async (kind, id, body) => save(kind, routeId(id), body),
    async remove(kind, rawId) {
      const id = routeId(rawId);
      try {
        if (!(await repo.remove(kind, id))) throw notFound();
      } catch (e) {
        if (e instanceof GestionForeignKeyError) throw inUse();
        throw e;
      }
      return { id };
    },
    suggestions: (kind) => repo.suggestions(kind),
  };
};
