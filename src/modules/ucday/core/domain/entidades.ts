/**
 * Underc0de Day: definición de los módulos CRUD (igual que includes/entities.php del backoffice
 * en PHP). Todo lo demás se arma a partir de acá: validación, listados, filtros, búsqueda,
 * orden, export/import y los formularios del panel (GET /ucday/meta devuelve esto mismo).
 *
 * SEGURIDAD: las tablas y columnas de las consultas salen SOLO de estas definiciones (lista
 * blanca). Nada del request se usa como identificador SQL.
 *
 * Tipos: text, textarea, int, money (ARS), money_usd, date, bool, enum, fk, multiselect_fk, image.
 */
export type TipoCampo =
  | "text"
  | "textarea"
  | "int"
  | "money"
  | "money_usd"
  | "date"
  | "bool"
  | "enum"
  | "fk"
  | "multiselect_fk"
  | "image";

export type EntidadKey =
  | "empresas"
  | "ingresos"
  | "niveles_sponsoreo"
  | "tipos_stand"
  | "egresos"
  | "areas"
  | "staff"
  | "asistentes";

export type Campo = {
  name: string;
  label: string;
  type: TipoCampo;
  required?: boolean;
  /** Se muestra en el listado. */
  list?: boolean;
  /** Tiene control de filtro en el listado. */
  filter?: boolean;
  /** Largo máximo (columnas varchar / text). */
  max?: number;
  options?: readonly string[];
  /** fk / multiselect_fk: a qué entidad apunta (se muestra su `nombre`). */
  rel?: EntidadKey;
  help?: string;
  group?: string;
  /** Ancho en el formulario (de 12). */
  col?: number;
  default?: string | number | boolean;
};

export type Entidad = {
  key: EntidadKey;
  table: string;
  singular: string;
  plural: string;
  /** Femenino para los mensajes ("creada", "eliminada"). */
  fem?: boolean;
  importable: boolean;
  /** Orden por defecto: [columna, dirección]. */
  orderBy: [string, "ASC" | "DESC"];
  /** Columna que se muestra cuando otra entidad apunta a esta. */
  labelCol: string;
  fields: readonly Campo[];
};

export const ESTADO_PAGO = ["Pago", "Seña", "Deuda", "Canje"] as const;
export const ESTADO_EGRESO = ["Pago", "Seña", "Deuda"] as const;
export const ESTADO_CONFIRMACION = ["Aceptado", "Esperando respuesta", "Rechazada"] as const;

const TEXT_MAX = 65535;

export const ENTIDADES: Record<EntidadKey, Entidad> = {
  empresas: {
    key: "empresas",
    table: "ucday_empresas",
    singular: "Empresa",
    plural: "Empresas",
    fem: true,
    importable: true,
    orderBy: ["nombre", "ASC"],
    labelCol: "nombre",
    fields: [
      { name: "nombre", label: "Empresa / Institución", type: "text", required: true, list: true, filter: true, max: 180, group: "Datos de la empresa", col: 6 },
      { name: "responsable", label: "Responsable", type: "text", list: true, filter: true, max: 160, group: "Datos de la empresa", col: 3 },
      { name: "telefono", label: "Teléfono", type: "text", list: true, filter: true, max: 60, group: "Datos de la empresa", col: 3 },
      { name: "a_que_se_dedican", label: "A qué se dedican", type: "textarea", filter: true, max: TEXT_MAX, group: "Datos de la empresa", col: 12 },
      { name: "web", label: "Sitio web", type: "text", max: 255, help: "Ej.: https://miempresa.com", group: "Presencia online", col: 4 },
      { name: "instagram", label: "Instagram", type: "text", max: 255, help: "Usuario (@miempresa) o link del perfil.", group: "Presencia online", col: 4 },
      { name: "logo", label: "Logo", type: "image", list: true, help: "JPG, PNG, GIF o WEBP. Se ajusta solo al subirla.", group: "Presencia online", col: 4 },
      {
        name: "area_id",
        label: "Área",
        type: "fk",
        rel: "areas",
        list: true,
        filter: true,
        help: "Área donde se ubica el stand. El desplegable muestra los espacios disponibles. Dejalo vacío si no va a tener stand.",
        group: "Stand y ubicación",
        col: 6,
      },
      { name: "stand_asignado", label: "Stand asignado", type: "text", list: true, filter: true, max: 100, help: "Número o código del stand dentro del área (ej.: A-12).", group: "Stand y ubicación", col: 6 },
      { name: "quiere_ser_sponsor", label: "¿Quiere ser sponsor?", type: "bool", list: true, filter: true, group: "Sponsoreo y estado", col: 3 },
      { name: "es_empresa_amiga", label: "Empresa amiga", type: "bool", list: true, filter: true, group: "Sponsoreo y estado", col: 3 },
      { name: "es_polo_tic", label: "Polo TIC", type: "bool", list: true, filter: true, group: "Sponsoreo y estado", col: 3 },
      { name: "mensaje_bienvenida", label: "Mensaje de bienvenida enviado", type: "bool", filter: true, group: "Sponsoreo y estado", col: 3 },
      { name: "publicado_redes", label: "Publicado en las redes", type: "bool", list: true, filter: true, help: "Marcalo cuando la empresa ya se anunció en las redes del evento.", group: "Sponsoreo y estado", col: 3 },
      {
        name: "estado_confirmacion",
        label: "Confirmación de asistencia",
        type: "enum",
        options: ESTADO_CONFIRMACION,
        default: "Esperando respuesta",
        list: true,
        filter: true,
        group: "Sponsoreo y estado",
        col: 6,
      },
      { name: "fecha_pago", label: "Fecha de pago", type: "date", list: true, filter: true, help: "Completala cuando el sponsor haya abonado.", group: "Sponsoreo y estado", col: 3 },
      { name: "fecha_inscripcion", label: "Fecha de inscripción", type: "date", list: true, filter: true, group: "Seguimiento", col: 4 },
      { name: "notas", label: "Notas", type: "textarea", max: TEXT_MAX, group: "Seguimiento", col: 12 },
    ],
  },

  ingresos: {
    key: "ingresos",
    table: "ucday_ingresos",
    singular: "Ingreso / Sponsor",
    plural: "Ingresos / Sponsors",
    importable: false,
    orderBy: ["id", "DESC"],
    labelCol: "id",
    fields: [
      { name: "empresa_id", label: "Empresa", type: "fk", rel: "empresas", required: true, list: true, filter: true, help: "Elegí una empresa existente o creá una nueva desde el módulo Empresas." },
      { name: "nivel_id", label: "Nivel de sponsoreo", type: "fk", rel: "niveles_sponsoreo", list: true, filter: true, help: "Al elegirlo se autocompleta el monto (podés editarlo)." },
      {
        name: "monto",
        label: "Monto en pesos",
        type: "money",
        list: true,
        help: "Editable: bajalo si es empresa amiga o ponelo en 0 si es canje. Si el sponsor paga en dólares, dejalo en 0 y usá el campo de abajo.",
      },
      {
        name: "monto_usd",
        label: "Monto en USD",
        type: "money_usd",
        list: true,
        help: "Completalo solo si el sponsor paga en dólares. La cotización para convertir a pesos se configura en Ajustes.",
      },
      { name: "estado_pago", label: "Estado de pago", type: "enum", options: ESTADO_PAGO, default: "Deuda", list: true, filter: true },
      { name: "envio_factura", label: "Envío de factura", type: "bool", list: true, filter: true },
      { name: "eleccion_lugar", label: "Elección de lugar", type: "text", list: true, filter: true, max: 180 },
      { name: "notas", label: "Notas", type: "textarea", max: TEXT_MAX },
    ],
  },

  niveles_sponsoreo: {
    key: "niveles_sponsoreo",
    table: "ucday_niveles_sponsoreo",
    singular: "Nivel de sponsoreo",
    plural: "Niveles de sponsoreo",
    importable: false,
    orderBy: ["precio", "DESC"],
    labelCol: "nombre",
    fields: [
      { name: "nombre", label: "Nombre", type: "text", required: true, list: true, filter: true, max: 120, help: "Ej.: Platinum, Gold, Silver, Bronze, Stand de ventas." },
      { name: "precio", label: "Precio", type: "money", required: true, list: true },
      { name: "descripcion", label: "Descripción", type: "textarea", list: true, max: 255 },
    ],
  },

  tipos_stand: {
    key: "tipos_stand",
    table: "ucday_tipos_stand",
    singular: "Tipo de stand",
    plural: "Tipos de stand",
    importable: false,
    orderBy: ["nombre", "ASC"],
    labelCol: "nombre",
    fields: [
      { name: "nombre", label: "Nombre", type: "text", required: true, list: true, filter: true, max: 120, help: "Ej.: Empresas, Educación, Institutos, Comida, Merchandising." },
      { name: "descripcion", label: "Descripción", type: "textarea", list: true, max: 255 },
    ],
  },

  egresos: {
    key: "egresos",
    table: "ucday_egresos",
    singular: "Egreso",
    plural: "Egresos",
    importable: false,
    orderBy: ["id", "DESC"],
    labelCol: "detalle",
    fields: [
      { name: "detalle", label: "Detalle", type: "text", required: true, list: true, filter: true, max: 200 },
      { name: "presupuesto", label: "Presupuesto", type: "money", list: true },
      { name: "gasto_previsto", label: "Gasto previsto", type: "money", list: true },
      { name: "estado", label: "Estado", type: "enum", options: ESTADO_EGRESO, default: "Deuda", list: true, filter: true },
      { name: "recibo_factura", label: "Recibo de factura", type: "bool", list: true, filter: true },
      { name: "encargado_id", label: "Encargado del pago y gestión", type: "fk", rel: "staff", list: true, filter: true },
      { name: "notas", label: "Notas", type: "textarea", max: TEXT_MAX },
    ],
  },

  areas: {
    key: "areas",
    table: "ucday_areas",
    singular: "Área",
    plural: "Áreas",
    fem: true,
    importable: false,
    orderBy: ["nombre", "ASC"],
    labelCol: "nombre",
    fields: [
      { name: "nombre", label: "Sector", type: "text", required: true, list: true, filter: true, max: 160 },
      {
        name: "cantidad_espacios",
        label: "Cantidad de espacios",
        type: "int",
        default: 0,
        list: true,
        help: "Cuántos stands entran en esta área. El dashboard calcula los disponibles solo.",
      },
      { name: "encargado_id", label: "Encargado", type: "fk", rel: "staff", list: true, filter: true },
      { name: "equipo", label: "Equipo", type: "multiselect_fk", rel: "staff", list: true },
      { name: "notas", label: "Notas", type: "textarea", max: 255 },
    ],
  },

  staff: {
    key: "staff",
    table: "ucday_staff",
    singular: "Staff",
    plural: "Staff",
    importable: false,
    orderBy: ["nombre", "ASC"],
    labelCol: "nombre",
    fields: [
      { name: "nombre", label: "Nombre", type: "text", required: true, list: true, filter: true, max: 120, col: 6 },
      { name: "contacto", label: "Contacto", type: "text", list: true, filter: true, max: 160, help: "Teléfono, mail o usuario.", col: 6 },
      { name: "necesita_seguro", label: "Necesita seguro", type: "bool", list: true, filter: true, col: 4 },
      { name: "es_voluntario", label: "Voluntario", type: "bool", list: true, filter: true, col: 4 },
      { name: "tiene_remera", label: "Tiene remera Underc0de", type: "bool", list: true, filter: true, col: 4 },
      { name: "notas", label: "Notas", type: "textarea", list: true, max: 255, col: 12 },
    ],
  },

  asistentes: {
    key: "asistentes",
    table: "ucday_asistentes",
    singular: "Asistente",
    plural: "Asistentes",
    importable: true,
    orderBy: ["nombre_apellido", "ASC"],
    labelCol: "nombre_apellido",
    fields: [
      { name: "nombre_apellido", label: "Nombre y apellido", type: "text", required: true, list: true, filter: true, max: 180 },
      { name: "telefono", label: "Teléfono", type: "text", list: true, filter: true, max: 60 },
      { name: "mail", label: "Mail", type: "text", list: true, filter: true, max: 180 },
    ],
  },
};

export const ENTIDAD_KEYS = Object.keys(ENTIDADES) as EntidadKey[];

export const entidadDe = (key: unknown): Entidad | null =>
  typeof key === "string" && Object.prototype.hasOwnProperty.call(ENTIDADES, key) ? ENTIDADES[key as EntidadKey] : null;

/** Columnas reales de la tabla (sin multiselect ni imagen, que se guardan aparte). */
export const columnasDe = (e: Entidad): Campo[] => e.fields.filter((f) => f.type !== "multiselect_fk" && f.type !== "image");

/** Búsqueda rápida: campos text, textarea y enum (como searchable_columns de PHP). */
export const columnasBusqueda = (e: Entidad): string[] =>
  e.fields.filter((f) => f.type === "text" || f.type === "textarea" || f.type === "enum").map((f) => f.name);

/** Exportables: todo menos contraseña (no hay acá). Plantilla = mismas columnas. */
export const camposExport = (e: Entidad): Campo[] => [...e.fields];

/** Importables: todo menos multiselect y la imagen (el logo NO se importa como texto: bug 15). */
export const camposImport = (e: Entidad): Campo[] => e.fields.filter((f) => f.type !== "multiselect_fk" && f.type !== "image");

/** Para el panel: GET /ucday/meta. */
export const metaPublica = () =>
  ENTIDAD_KEYS.map((k) => {
    const e = ENTIDADES[k];
    return {
      key: e.key,
      singular: e.singular,
      plural: e.plural,
      fem: !!e.fem,
      importable: e.importable,
      orderBy: e.orderBy,
      fields: e.fields.map((f) => ({ ...f, options: f.options ? [...f.options] : undefined })),
    };
  });
