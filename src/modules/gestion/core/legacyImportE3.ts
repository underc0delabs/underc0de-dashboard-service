/**
 * Importación de empresas, pasantes, pasantías y publicaciones del sistema de gestión en PHP
 * (MySQL undercom_bd) y de sus adjuntos (uploads/{logos,contratos,cv,flyers}). Re-ejecutable:
 * cada fila guarda su id viejo (legacyId) y cada archivo se compara por contenido (sha256).
 *
 * Parte pura: conversión de filas. infrastructure/legacyImporterE3.ts la aplica.
 */
import { ARCHIVO_CONFIG, extensionDe, limpiarNombreOriginal, type ArchivoTipo } from "./domain/archivos.js";
import { MEDIOS, MODALIDADES, PRACTICAS, ESTADOS_PUBLICACION } from "./domain/e3Input.js";
import { cleanDate, cleanText } from "./legacyImport.js";

type Id = number | string;
type Flag = number | string | boolean | null;

export type LegacyEmpresa = {
  id: Id;
  nombre: string;
  encargado: string;
  telefono: string;
  web: string | null;
  instagram: string | null;
  logo_ruta: string | null;
  logo_nombre: string | null;
  contrato_ruta: string | null;
  contrato_nombre: string | null;
  contactada: Flag;
  realiza_donacion: Flag;
  tipo_donacion_id: Id | null;
  tipo_acuerdo: string | null;
};
export type LegacyPasante = {
  id: Id;
  nombre_apellido: string;
  telefono: string;
  email: string | null;
  instituto_id: Id | null;
  tipo_practica: string;
  insercion_laboral: Flag;
  cv_ruta: string | null;
  cv_nombre: string | null;
};
export type LegacyPasantia = {
  id: Id;
  pasante_id: Id;
  empresa_id: Id;
  modalidad: string;
  fecha_inicio: string;
  fecha_fin: string | null;
  tiene_seguro: Flag;
  notas: string | null;
};
export type LegacyPublicacion = {
  id: Id;
  titulo: string;
  descripcion: string | null;
  medio: string;
  estado: string;
  fecha_publicacion: string;
  flyer_ruta: string | null;
  flyer_nombre: string | null;
};
export type LegacyE3 = {
  empresas?: LegacyEmpresa[];
  pasantes?: LegacyPasante[];
  pasantias?: LegacyPasantia[];
  publicaciones?: LegacyPublicacion[];
};

export const E3_KEYS = ["empresas", "pasantes", "pasantias", "publicaciones"] as const;

export const legacyIdOf = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

const flag = (v: unknown) => v === true || v === 1 || v === "1";
const str = (v: unknown, max: number) => String(cleanText(v) ?? "").slice(0, max);
const opt = (v: unknown, max: number) => {
  const s = cleanText(v);
  return s === null ? null : s.slice(0, max);
};

/** Adjunto de una fila vieja: nombre en uploads/<carpeta> (solo el basename) y nombre original. */
export type LegacyArchivo = { tipo: ArchivoTipo; origen: string; nombre: string; ext: string } | null;

export const legacyArchivo = (tipo: ArchivoTipo, ruta: unknown, nombre: unknown): LegacyArchivo => {
  const r = cleanText(ruta);
  if (!r) return null;
  const origen = r.split(/[\\/]/).pop() ?? "";
  if (!origen || origen === "." || origen === "..") return null;
  return {
    tipo,
    origen,
    nombre: limpiarNombreOriginal(cleanText(nombre) ?? origen),
    ext: extensionDe(origen),
  };
};

export const extensionPermitida = (a: NonNullable<LegacyArchivo>) => ARCHIVO_CONFIG[a.tipo].extensiones.includes(a.ext);

export const mapEmpresa = (e: LegacyEmpresa, tipoDonacionMap: Map<number, number>) => {
  const realizaDonacion = flag(e.realiza_donacion);
  const tdLegacy = legacyIdOf(e.tipo_donacion_id);
  return {
    nombre: str(e.nombre, 150),
    encargado: str(e.encargado, 150),
    telefono: str(e.telefono, 50),
    web: opt(e.web, 255),
    instagram: opt(e.instagram, 255),
    contactada: flag(e.contactada),
    realizaDonacion,
    tipoDonacionId: tdLegacy === null ? null : tipoDonacionMap.get(tdLegacy) ?? null,
    /** Había un tipo en gestión pero no está importado (se avisa). */
    tipoDonacionPerdido: tdLegacy !== null && !tipoDonacionMap.has(tdLegacy),
    tipoAcuerdo: cleanText(e.tipo_acuerdo),
  };
};

export const mapPasante = (p: LegacyPasante, institutoMap: Map<number, number>) => {
  const iLegacy = legacyIdOf(p.instituto_id);
  return {
    nombreApellido: str(p.nombre_apellido, 150),
    telefono: str(p.telefono, 50),
    email: opt(p.email, 150),
    institutoId: iLegacy === null ? null : institutoMap.get(iLegacy) ?? null,
    institutoPerdido: iLegacy !== null && !institutoMap.has(iLegacy),
    tipoPractica: (PRACTICAS as readonly string[]).includes(p.tipo_practica) ? p.tipo_practica : "profesional",
    insercionLaboral: flag(p.insercion_laboral),
  };
};

export const mapPasantia = (p: LegacyPasantia) => ({
  modalidad: (MODALIDADES as readonly string[]).includes(p.modalidad) ? p.modalidad : "presencial",
  fechaInicio: cleanDate(p.fecha_inicio),
  fechaFin: cleanDate(p.fecha_fin),
  tieneSeguro: flag(p.tiene_seguro),
  notas: cleanText(p.notas),
});

/** SET de MySQL ("instagram,whatsapp") → solo medios conocidos, en el orden de MEDIOS. */
export const mapMedios = (v: unknown): string => {
  const set = new Set(String(v ?? "").split(",").map((m) => m.trim()));
  const list = MEDIOS.filter((m) => set.has(m));
  return (list.length ? list : ["instagram"]).join(",");
};

export const mapPublicacion = (p: LegacyPublicacion) => ({
  titulo: str(p.titulo, 200),
  descripcion: cleanText(p.descripcion),
  medios: mapMedios(p.medio),
  estado: (ESTADOS_PUBLICACION as readonly string[]).includes(p.estado) ? p.estado : "pendiente",
  fechaPublicacion: cleanDate(p.fecha_publicacion),
});
