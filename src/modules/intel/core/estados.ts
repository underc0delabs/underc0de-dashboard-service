import type { ObjectSchema } from "./validar.js";

/**
 * Estados, transiciones y esquemas de Intelligence (iguales a intel/datos.php y intel/cambios.php).
 */

/** Agentes del sistema (sus instrucciones viven en intel/agentes/agents/*.md). */
export const AGENTES: Record<string, { nombre: string; rol: string }> = {
  "forum-analyst": { nombre: "Forum Data Analyst", rol: "Tendencias, actividad, anomalías y horarios de publicación." },
  "seo-analyst": { nombre: "SEO Analyst", rol: "Search Console, CTR, posiciones, títulos, enlaces internos e indexabilidad." },
  "geo-analyst": { nombre: "GEO Analyst", rol: "Claridad, estructura, autoría y fuentes para buscadores con IA." },
  "post-optimizer": { nombre: "Post Optimization Analyst", rol: "Auditoría de publicaciones existentes y propuestas de mejora." },
  "content-researcher": { nombre: "Content Opportunity Researcher", rol: "Temas buscados que el foro todavía no cubre." },
  "content-writer": { nombre: "Technical Content Writer", rol: "Borradores originales en BBCode para revisión humana." },
  "content-reviewer": { nombre: "Content Quality Reviewer", rol: "Revisión técnica, fuentes, originalidad y seguridad del contenido." },
  "strategy-advisor": { nombre: "Strategy & Growth Advisor", rol: "Consolida conclusiones y prioriza las mejoras." },
  implementador: { nombre: "Implementador", rol: "Convierte una recomendación en cambios exactos para aprobar con un clic (nunca los aplica)." },
  inspector: { nombre: "Inspector del sitio", rol: "Recorre el sitio público y las estadísticas y lista los problemas encontrados." },
};

export const ESQ_EJECUCION_INICIO: ObjectSchema = {
  type: "object",
  properties: {
    agente: {
      type: "string",
      enum: [...Object.keys(AGENTES), "orquestador"],
    },
    tarea: { type: "string", maxLength: 120 },
  },
  required: ["agente"],
  additionalProperties: false,
};

export const ESQ_EJECUCION_FIN: ObjectSchema = {
  type: "object",
  properties: {
    id: { type: "integer", minimum: 1 },
    estado: { type: "string", enum: ["ok", "error", "cancelada"] },
    resumen: { type: "string", maxLength: 4000 },
    error: { type: "string", maxLength: 500 },
  },
  required: ["id", "estado"],
  additionalProperties: false,
};

/* ---------- Recomendaciones ---------- */

export const REC_ESTADOS = ["NEW", "REVIEWED", "APPROVED", "IN_PROGRESS", "IMPLEMENTED", "MEASURED", "REJECTED"] as const;
export type RecEstado = (typeof REC_ESTADOS)[number];

export const REC_TRANSICIONES: Record<RecEstado, readonly RecEstado[]> = {
  NEW: ["REVIEWED", "APPROVED", "REJECTED"],
  REVIEWED: ["APPROVED", "REJECTED"],
  APPROVED: ["IN_PROGRESS", "REJECTED"],
  IN_PROGRESS: ["IMPLEMENTED", "REJECTED"],
  IMPLEMENTED: ["MEASURED"],
  MEASURED: [],
  REJECTED: ["NEW"],
};

export const ESQ_RECOMENDACION: ObjectSchema = {
  type: "object",
  properties: {
    agente: {
      type: "string",
      enum: ["forum-analyst", "seo-analyst", "geo-analyst", "post-optimizer", "content-researcher", "strategy-advisor", "inspector"],
    },
    ejecucion_id: { type: "integer", minimum: 1 },
    titulo: { type: "string", minLength: 8, maxLength: 200 },
    problema: { type: "string", minLength: 20, maxLength: 3000 },
    evidencia: { type: "string", minLength: 20, maxLength: 4000, description: "Datos concretos con fuente, período y valores (obligatorio)." },
    impacto: { type: "string", maxLength: 300, description: "Impacto esperado, marcado como estimación." },
    esfuerzo: { type: "string", enum: ["bajo", "medio", "alto"] },
    confianza: { type: "string", enum: ["baja", "media", "alta"] },
    accion: { type: "string", minLength: 10, maxLength: 2000 },
    responsable: {
      type: "string",
      enum: ["agente", "staff"],
      description:
        '"agente" solo si se resuelve editando título/texto del primer mensaje de UN tema, la descripción de un foro o fijando/desfijando un tema (indicá el topic_id o board_id en la acción); "staff" para todo lo demás.',
    },
    prioridad: { type: "integer", minimum: 1, maximum: 100 },
    metrica_exito: { type: "string", maxLength: 300 },
    validacion: { type: "string", maxLength: 300 },
  },
  required: ["agente", "titulo", "problema", "evidencia", "esfuerzo", "confianza", "accion", "prioridad", "metrica_exito"],
  additionalProperties: false,
};

/* ---------- Oportunidades ---------- */

export const OP_ESTADOS = ["nueva", "en_borrador", "descartada"] as const;

export const ESQ_OPORTUNIDAD: ObjectSchema = {
  type: "object",
  properties: {
    titulo: { type: "string", minLength: 8, maxLength: 200 },
    categoria: { type: "string", maxLength: 120 },
    palabra_clave: { type: "string", minLength: 2, maxLength: 150 },
    secundarias: { type: "array", items: { type: "string", maxLength: 80 }, maxItems: 10 },
    intencion: { type: "string", enum: ["informacional", "navegacional", "transaccional", "comercial", "mixta"] },
    evidencia: {
      type: "string",
      minLength: 20,
      maxLength: 3000,
      description: "Evidencia de demanda con fuente (Search Console, Trends, etc.). Sin inventar volúmenes.",
    },
    competencia: { type: "string", maxLength: 300, description: "Solo si hay datos adecuados." },
    relacionado: { type: "string", maxLength: 2000, description: "Temas existentes del foro relacionados (URLs)." },
    justificacion: { type: "string", minLength: 20, maxLength: 2000 },
    prioridad: { type: "integer", minimum: 1, maximum: 100 },
  },
  required: ["titulo", "palabra_clave", "intencion", "evidencia", "justificacion", "prioridad"],
  additionalProperties: false,
};

/* ---------- Borradores (aprobación humana obligatoria) ---------- */

export const BORRADOR_ESTADOS = [
  "IDEA",
  "RESEARCHING",
  "DRAFT",
  "REVIEW",
  "READY_FOR_APPROVAL",
  "APPROVED",
  "PUBLISHING",
  "PUBLISHED",
  "REJECTED",
  "FAILED",
  "CANCELLED",
] as const;
export type BorradorEstado = (typeof BORRADOR_ESTADOS)[number];

/** Estados en los que el contenido todavía se puede editar. */
export const BORRADOR_EDITABLE: readonly BorradorEstado[] = ["IDEA", "RESEARCHING", "DRAFT", "REVIEW", "READY_FOR_APPROVAL", "REJECTED", "FAILED"];

export type QuienBorrador = "agente" | "admin" | "sistema";

/**
 * Transiciones. 'agente' = lo puede hacer un agente vía MCP; 'admin' = solo un admin desde el
 * panel; 'sistema' = la publicación. APPROVED y la publicación son exclusivamente humanas.
 */
export const BORRADOR_TRANSICIONES: Record<BorradorEstado, Partial<Record<BorradorEstado, QuienBorrador>>> = {
  IDEA: { RESEARCHING: "agente", DRAFT: "agente", CANCELLED: "admin" },
  RESEARCHING: { DRAFT: "agente", CANCELLED: "admin" },
  DRAFT: { REVIEW: "agente", CANCELLED: "admin" },
  REVIEW: { READY_FOR_APPROVAL: "agente", DRAFT: "agente", CANCELLED: "admin" },
  READY_FOR_APPROVAL: { APPROVED: "admin", REJECTED: "admin", DRAFT: "admin" },
  APPROVED: { PUBLISHING: "sistema", DRAFT: "admin", CANCELLED: "admin" },
  PUBLISHING: { PUBLISHED: "sistema", FAILED: "sistema" },
  PUBLISHED: {},
  REJECTED: { DRAFT: "admin", CANCELLED: "admin" },
  FAILED: { APPROVED: "admin", DRAFT: "admin", CANCELLED: "admin" },
  CANCELLED: {},
};

export const ESQ_BORRADOR: ObjectSchema = {
  type: "object",
  properties: {
    oportunidad_id: { type: "integer", minimum: 1 },
    titulo: { type: "string", minLength: 8, maxLength: 100 },
    contenido: { type: "string", minLength: 200, maxLength: 60000, description: "Cuerpo en BBCode compatible con SMF." },
    board_id: { type: "integer", minimum: 1 },
    fuentes: { type: "string", maxLength: 4000, description: "Fuentes consultadas, una por línea (URL + descripción)." },
  },
  required: ["titulo", "contenido"],
  additionalProperties: false,
};

export const ESQ_BORRADOR_EDICION: ObjectSchema = {
  type: "object",
  properties: {
    id: { type: "integer", minimum: 1 },
    titulo: { type: "string", minLength: 8, maxLength: 100 },
    contenido: { type: "string", minLength: 200, maxLength: 60000 },
    board_id: { type: "integer", minimum: 1 },
    fuentes: { type: "string", maxLength: 4000 },
  },
  required: ["id"],
  additionalProperties: false,
};

export const ESQ_REVISION: ObjectSchema = {
  type: "object",
  properties: {
    id: { type: "integer", minimum: 1 },
    aprobado: { type: "boolean", description: "true = listo para aprobación humana; false = vuelve al redactor." },
    observaciones: { type: "string", minLength: 20, maxLength: 6000 },
  },
  required: ["id", "aprobado", "observaciones"],
  additionalProperties: false,
};

/* ---------- Cambios en el foro (agente implementador) ---------- */

export const CAMBIO_TIPOS = ["editar_tema", "descripcion_foro", "fijar_tema"] as const;
export type CambioTipo = (typeof CAMBIO_TIPOS)[number];
export const CAMBIO_MAX_ACCIONES = 10;
export const CAMBIO_ESTADOS = ["BORRADOR", "PROPUESTO", "APROBADO", "APLICANDO", "APLICADO", "RECHAZADO", "FALLIDO", "REVIRTIENDO", "REVERTIDO"] as const;

export const ESQ_CAMBIO_INICIO: ObjectSchema = {
  type: "object",
  properties: {
    recomendacion_id: { type: "integer", minimum: 1 },
    resumen: { type: "string", minLength: 10, maxLength: 1000 },
    metrica_inicial: { type: "string", minLength: 5, maxLength: 200 },
    ventana_medicion: { type: "string", maxLength: 60 },
    guia_manual: { type: "string", maxLength: 8000 },
  },
  required: ["recomendacion_id", "resumen", "metrica_inicial"],
  additionalProperties: false,
};

export const ESQ_CAMBIO_ACCION: ObjectSchema = {
  type: "object",
  properties: {
    cambio_id: { type: "integer", minimum: 1 },
    tipo: { type: "string", enum: CAMBIO_TIPOS },
    objetivo_id: { type: "integer", minimum: 1 },
    titulo: { type: "string", minLength: 5, maxLength: 100 },
    cuerpo: { type: "string", minLength: 20, maxLength: 60000 },
    descripcion: { type: "string", maxLength: 500 },
    fijo: { type: "boolean" },
    motivo: { type: "string", minLength: 10, maxLength: 1000 },
  },
  required: ["cambio_id", "tipo", "objetivo_id", "motivo"],
  additionalProperties: false,
};

/* ---------- Agentes desde el panel (cola de trabajos) ---------- */

export type TareaAgentes = {
  titulo: string;
  desc: string;
  argumento: "fecha" | "foco" | "cantidad" | "recomendacion" | null;
  oculta?: boolean;
};

export const TAREAS_AGENTES: Record<string, TareaAgentes> = {
  "informe-mejora": {
    titulo: "Ciclo mensual de mejora",
    desc: "El inspector recorre el sitio, el analista elige las mejoras y el ejecutor prepara los cambios. El resultado queda en el Plan del mes para aplicar con un clic.",
    argumento: null,
  },
  "analisis-diario": {
    titulo: "Análisis diario",
    desc: "Analiza un día contra los 28 anteriores y registra recomendaciones.",
    argumento: "fecha",
  },
  "investigar-contenido": {
    titulo: "Investigar contenido",
    desc: "Busca temas que la gente busca y el foro no cubre.",
    argumento: "foco",
  },
  "redactar-borradores": {
    titulo: "Redactar artículos",
    desc: "Escribe artículos completos (~5000 palabras, con imágenes) en el foro que corresponde. Quedan en el Estudio para que los publiques con un clic.",
    argumento: "cantidad",
  },
  "preparar-cambios": {
    titulo: "Preparar cambios",
    desc: "Convierte una recomendación aprobada en cambios exactos en el foro, para que los apruebes.",
    argumento: "recomendacion",
    oculta: true,
  },
};

export const TRABAJO_ESTADOS = ["PENDIENTE", "EN_CURSO", "OK", "ERROR", "CANCELANDO", "CANCELADO"] as const;
