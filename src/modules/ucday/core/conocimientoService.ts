import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { extraerTextoKb, kbLen, parseKbTexto, type KbArchivoSubido } from "./domain/kbExtraer.js";
import { toId } from "./domain/tareasInput.js";

/**
 * Base de conocimiento del Asistente IA (antes conocimiento.php + includes/kb.php), por edición:
 * texto libre (kb_texto) y documentos de los que se guarda solo el texto extraído.
 */
export type KbArchivoRow = { id: number; nombre: string; chars: number; createdAt: string | Date };

export interface IConocimientoRepository {
  edicionExiste(edicionId: number): Promise<boolean>;
  getTexto(edicionId: number): Promise<string>;
  setTexto(edicionId: number, texto: string): Promise<void>;
  listArchivos(edicionId: number): Promise<KbArchivoRow[]>;
  /** Para el asistente: nombre y texto, del más viejo al más nuevo. */
  textosArchivos(edicionId: number): Promise<Array<{ nombre: string; texto: string }>>;
  addArchivo(edicionId: number, nombre: string, texto: string, chars: number): Promise<number>;
  deleteArchivo(edicionId: number, id: number): Promise<boolean>;
}

const noExiste = (que: string) => new CodedError(ERROR_CODES.UDY_TAR_NOT_FOUND, `${que} no existe.`, 404);

/** Tope de documentos por edición (el asistente igual usa solo los primeros 60.000 caracteres). */
export const KB_ARCHIVOS_MAX = 50;

export const ConocimientoService = (repo: IConocimientoRepository) => {
  const edicion = async (raw: unknown): Promise<number> => {
    const id = toId(raw);
    if (id === null || !(await repo.edicionExiste(id))) throw noExiste("La edición");
    return id;
  };
  const archivoJson = (a: KbArchivoRow) => ({
    id: a.id,
    nombre: a.nombre,
    chars: a.chars,
    createdAt: a.createdAt instanceof Date ? a.createdAt.toISOString() : a.createdAt,
  });

  return {
    async ver(rawEd: unknown) {
      const ed = await edicion(rawEd);
      const [texto, archivos] = await Promise.all([repo.getTexto(ed), repo.listArchivos(ed)]);
      return { texto, archivos: archivos.map(archivoJson) };
    },

    async guardarTexto(rawEd: unknown, body: unknown) {
      const ed = await edicion(rawEd);
      const texto = parseKbTexto(body);
      await repo.setTexto(ed, texto);
      return { chars: kbLen(texto) };
    },

    async subir(rawEd: unknown, file: KbArchivoSubido | undefined) {
      const ed = await edicion(rawEd);
      if ((await repo.listArchivos(ed)).length >= KB_ARCHIVOS_MAX) {
        throw new CodedError(ERROR_CODES.UDY_KB_INVALID, `La edición ya tiene ${KB_ARCHIVOS_MAX} documentos. Borrá alguno para subir otro.`, 409);
      }
      const { nombre, texto } = extraerTextoKb(file);
      const chars = kbLen(texto);
      const id = await repo.addArchivo(ed, nombre, texto, chars);
      return { archivo: { id, nombre, chars, createdAt: new Date().toISOString() } };
    },

    async borrar(rawEd: unknown, rawId: unknown) {
      const ed = await edicion(rawEd);
      const id = toId(rawId);
      if (id === null || !(await repo.deleteArchivo(ed, id))) throw noExiste("El documento");
      return { id };
    },
  };
};

export type IConocimientoService = ReturnType<typeof ConocimientoService>;
