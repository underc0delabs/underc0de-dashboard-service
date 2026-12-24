import { randomBytes } from "node:crypto";
import { BORRADOR_ESTADOS, REC_ESTADOS, type RecEstado } from "../../core/estados.js";
import { esFecha } from "../../core/fechas.js";
import { mbLen, mbSub } from "../../core/validar.js";
import { conflicto, idDe, rechazo, textoDe } from "./tipos.js";

/**
 * Piezas puras compartidas por las secciones de flujo de Intelligence (plan, recomendaciones,
 * seo, cambios, oportunidades, estudio, agentes, configuracion): validación del body, decisiones de
 * estado y los pedidos "Pedírselo a Claude" (antes intel_prompt* de intel/lib.php).
 * Sin base de datos: se prueban en flujos.test.ts.
 */

/* ---------- Validación del body ---------- */

/** Id obligatorio del body (o error 400). */
export const idObligatorio = (v: unknown, mensaje = "Falta el id."): number => {
  const id = idDe(v);
  if (id === null) throw rechazo(mensaje);
  return id;
};

/** Casilla de confirmación del formulario (checkbox → true / "1" / "on"). */
export const confirmado = (v: unknown): boolean => v === true || v === 1 || v === "1" || v === "on" || v === "true";

/** Huella SHA-256 que vio el admin (64 hex en minúsculas) o '' si no vino o no tiene ese formato. */
export const huellaDe = (v: unknown): string => (typeof v === "string" && /^[0-9a-f]{64}$/.test(v) ? v : "");

/**
 * Error de una regla (las funciones de datos devuelven el mensaje): 409 si el registro cambió
 * mientras tanto, 400 en el resto. Se muestra tal cual en el panel.
 */
export const fallo = (mensaje: string) => (/cambió (mientras|después)|modificó el borrador/i.test(mensaje) ? conflicto(mensaje) : rechazo(mensaje));

/* ---------- Recomendaciones ---------- */

export const REC_ETIQUETAS: Record<RecEstado, string> = {
  NEW: "Nueva",
  REVIEWED: "Revisada",
  APPROVED: "Aprobada",
  IN_PROGRESS: "En curso",
  IMPLEMENTED: "Implementada",
  MEASURED: "Medida",
  REJECTED: "Rechazada",
};

/** Largo máximo de cada dato extra de una transición (= columnas de intel_recomendaciones). */
export const REC_EXTRA_MAX: Record<string, number> = {
  motivo_rechazo: 500,
  metrica_inicial: 200,
  fecha_implementacion: 10,
  objetivo: 200,
  ventana_medicion: 60,
  resultado: 500,
  variacion: 60,
  confianza_resultado: 5,
  factores_externos: 500,
};

/**
 * Body de "rec_estado" (igual que recomendaciones.php): id, nuevo y los datos extra que vengan
 * como texto. Valida fecha y confianza; el ciclo de vida lo valida recTransicion.
 */
export const validarRecEstado = (body: Record<string, unknown>): { id: number; nuevo: RecEstado; extra: Record<string, string> } => {
  const id = idObligatorio(body.id, "Falta la recomendación.");
  const extra: Record<string, string> = {};
  for (const [c, max] of Object.entries(REC_EXTRA_MAX)) {
    const v = body[c];
    if (typeof v !== "string") continue;
    const t = v.trim();
    if (mbLen(t) > max) throw rechazo(`El campo ${c.replace(/_/g, " ")} admite hasta ${max} caracteres.`);
    extra[c] = t;
  }
  if (extra.fecha_implementacion !== undefined && extra.fecha_implementacion !== "" && !esFecha(extra.fecha_implementacion)) {
    throw rechazo("La fecha de implementación no es válida.");
  }
  if (extra.confianza_resultado !== undefined && extra.confianza_resultado !== "" && !["baja", "media", "alta"].includes(extra.confianza_resultado)) {
    throw rechazo("Confianza inválida.");
  }
  const nuevo = body.nuevo;
  if (typeof nuevo !== "string" || !(REC_ESTADOS as readonly string[]).includes(nuevo)) throw rechazo("Estado inválido.");
  return { id, nuevo: nuevo as RecEstado, extra };
};

/* ---------- Estudio de contenido (borradores) ---------- */

export const BORRADOR_ETIQUETAS: Record<string, string> = {
  IDEA: "Idea",
  RESEARCHING: "Investigando",
  DRAFT: "Borrador",
  REVIEW: "En revisión",
  READY_FOR_APPROVAL: "Listo para aprobar",
  APPROVED: "Aprobado",
  PUBLISHING: "Publicando",
  PUBLISHED: "Publicado",
  REJECTED: "Rechazado",
  FAILED: "Falló",
  CANCELLED: "Cancelado",
};

/** Body de "guardar" del Estudio → datos para validar con ESQ_BORRADOR_EDICION (solo campos conocidos). */
export const datosGuardarBorrador = (id: number, body: Record<string, unknown>): Record<string, unknown> => {
  const datos: Record<string, unknown> = { id };
  for (const c of ["titulo", "contenido", "fuentes"]) {
    if (typeof body[c] === "string") datos[c] = body[c];
  }
  const board = body.board_id;
  if (board !== "" && board !== null && board !== undefined && /^\d{1,10}$/.test(String(board))) datos.board_id = Number(board);
  return datos;
};

/**
 * Decisión del cambio de estado de un borrador pedido por un admin (acción "estado" del Estudio).
 * Igual que estudio.php: estados válidos (nunca PUBLISHING/PUBLISHED a mano), motivo para rechazar
 * y, para aprobar, foro elegido, contenido completo, la versión exacta que vio y la confirmación.
 * Devuelve qué transición pedir (la regla de quién puede la aplica borradorTransicion).
 */
export const decidirEstadoBorrador = (
  b: { estado: string; version: number | string; board_id: number | null; titulo: string; contenido: string },
  body: Record<string, unknown>,
  yo: string,
  ahora: Date = new Date(),
  clave: () => string = () => randomBytes(16).toString("hex"),
): { nuevo: string; detalle: string; extra: Record<string, unknown> } => {
  const nuevo = typeof body.nuevo === "string" ? body.nuevo : "";
  let detalle = typeof body.detalle === "string" ? body.detalle.trim() : "";
  let extra: Record<string, unknown> = {};
  if (!(BORRADOR_ESTADOS as readonly string[]).includes(nuevo) || nuevo === "PUBLISHING" || nuevo === "PUBLISHED") {
    throw rechazo("Estado inválido.");
  }
  if (nuevo === "REJECTED" && detalle === "") throw rechazo("Indicá el motivo del rechazo.");
  if (nuevo === "APPROVED") {
    if (!b.board_id) throw rechazo("Elegí el foro donde se va a publicar antes de aprobar.");
    if (mbLen(String(b.contenido ?? "").trim()) < 200 || mbLen(String(b.titulo ?? "").trim()) < 8) {
      throw rechazo("El borrador está incompleto (título o contenido demasiado cortos).");
    }
    const version = typeof body.version === "number" || typeof body.version === "string" ? String(body.version) : "";
    if (version !== String(b.version)) throw conflicto("El borrador cambió mientras lo revisabas. Revisá la última versión antes de aprobar.");
    if (!confirmado(body.confirmo)) throw rechazo("Confirmá que revisaste el contenido completo.");
    extra = { aprobado_por: yo, aprobado_en: ahora, version_aprobada: Number(b.version), clave_publicacion: clave(), error: null };
    detalle = `aprobada la versión ${b.version}`;
  }
  return { nuevo, detalle: mbSub(detalle, 0, 400), extra };
};

/* ---------- Tokens del servidor MCP ---------- */

export const URL_MCP = "https://api.underc0de.net/api/v1/gestion/intel/mcp";

/** Nombre de un token: 3 a 40 caracteres (letras, números, punto, guión, guión bajo), igual que el PHP. */
export const validarNombreToken = (v: unknown): string => {
  const nombre = typeof v === "string" ? v.trim() : "";
  if (!/^[a-z0-9][a-z0-9._-]{2,39}$/i.test(nombre)) {
    throw rechazo("El nombre del token debe tener entre 3 y 40 caracteres (letras, números, punto, guión).");
  }
  return nombre;
};

/** Comando para conectar Claude Code al servidor MCP del panel con un token. */
export const comandoClaudeCode = (token: string, url = URL_MCP): string =>
  `claude mcp add --transport http underc0de-intel ${url} --header "X-Intel-Token: ${token}"`;

/* ---------- Agentes ---------- */

/** Argumento de una tarea tal cual lo escribió el admin (lo valida trabajoEncolar según la tarea). */
export const argumentoTarea = (v: unknown): string => {
  const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : "";
  if (mbLen(s) > 200) throw rechazo("El argumento es demasiado largo.");
  return s.trim();
};

/** Últimas n líneas de un registro (para el pedido a Claude de un trabajo con error). */
export const ultimasLineas = (texto: string | null | undefined, n = 15): string => String(texto ?? "").split("\n").slice(-n).join("\n");

/* ---------- Pedírselo a Claude (antes intel_prompt* de lib.php) ---------- */

export const CONTEXTO_CLAUDE =
  'Contexto: Underc0de (https://underc0de.org/) es una comunidad de informática. Tiene un foro SMF 2.1 (PHP + MySQL, en Docker) y un panel de administración en underc0de.net (HTML + Alpine.js) sobre la API de la app (Node.js 16 + Express + TypeScript + PostgreSQL, repositorio underc0de-dashboard-service) con el módulo "Underc0de Intelligence", que lee el foro por un puente de solo lectura (u0intel-bridge) y se conecta a Google Analytics 4, Search Console y la API de Claude.';

export const DONDE_SE_CONFIGURA =
  "Variables INTEL_* del .env de la API (underc0de-dashboard-service, en el VPS); se leen en src/modules/intel/core/config.ts.";

/** Arma el pedido. tipo: 'error' | 'mejora'. secciones: [título, texto] (las vacías se omiten). */
export const prompt = (tipo: "error" | "mejora", titulo: string, secciones: Array<[string, unknown]>, pedido: string): string => {
  let t = `${tipo === "error" ? "Necesito resolver un error" : "Necesito implementar una mejora"} en Underc0de: ${titulo.trim()}\n\n${CONTEXTO_CLAUDE}\n\n`;
  for (const [nombre, texto] of secciones) {
    const s = String(texto ?? "").trim();
    if (s !== "") t += `${nombre}:\n${s}\n\n`;
  }
  return `${t}Qué necesito:\n${pedido.trim()}\n\nNo hagas cambios en producción sin mostrarme antes exactamente qué vas a ejecutar, y no borres datos.`;
};

export const PEDIDO_ERROR =
  "1. La causa más probable, explicada simple.\n2. Cómo confirmarlo (consultas SQL de solo lectura, archivos o logs a revisar).\n3. La solución paso a paso.\n4. Cómo verificar que quedó resuelto.";

export const PEDIDO_MEJORA =
  "1. Un plan concreto para implementarla (qué cambiar y dónde).\n2. Los cambios exactos (código, configuración o textos).\n3. Riesgos y cómo deshacerlo.\n4. Cómo medir si funcionó.";

/** Error o falla de un proceso del sistema. */
export const promptFallo = (donde: string, error: string, contexto: Array<[string, unknown]> = []): string =>
  prompt("error", donde, [["Dónde ocurre", donde], ["Mensaje de error", error], ...contexto], PEDIDO_ERROR);

/** Recomendación de los agentes (mejora o problema detectado). */
export const promptRecomendacion = (r: Record<string, any>): string =>
  prompt(
    "mejora",
    String(r.titulo ?? ""),
    [
      ["Problema", r.problema],
      ["Evidencia (datos reales)", r.evidencia],
      ["Qué proponen hacer", r.accion],
      ["Impacto esperado", r.impacto],
      ["Cómo saber si funcionó", r.metrica_exito],
      ["Cómo validarlo", r.validacion],
      [
        "Datos",
        `Recomendación #${Number(r.id) || 0} · prioridad ${Number(r.prioridad) || 0}/100 · esfuerzo ${r.esfuerzo ?? "?"} · confianza ${r.confianza ?? "?"} · detectada por ${r.agente ?? "?"}`,
      ],
    ],
    PEDIDO_MEJORA,
  );

/** Oportunidad de contenido → pedido para escribir el artículo. */
export const promptOportunidad = (o: Record<string, any>): string =>
  prompt(
    "mejora",
    `publicar un artículo sobre "${o.titulo}" en el foro`,
    [
      ["Por qué hace falta (demanda real)", o.evidencia],
      ["Justificación", o.justificacion],
      ["Palabra clave principal", `${o.palabra_clave} (intención ${o.intencion})`],
      ["Palabras clave secundarias", o.secundarias],
      ["Competencia", o.competencia],
      ["Contenido relacionado que ya hay en el foro", o.relacionado],
    ],
    "1. Un artículo original de unas 5000 palabras en BBCode de SMF (índice, secciones, ejemplos paso a paso con [code], errores comunes, preguntas frecuentes, conclusión y fuentes).\n2. Un título descriptivo de menos de 100 caracteres.\n3. En qué foro de Underc0de conviene publicarlo y por qué.\n4. 3 a 6 imágenes de Wikimedia Commons con licencia libre y su crédito.\n5. Enlaces a los temas relacionados del foro.",
  );

export const COMO_SE_APLICA_CAMBIO =
  "El panel llama al MCP del foro (edit_post, update_board o set_topic_state) con la key INTEL_FORO_MCP_KEY, después de verificar que el tema no cambió desde la propuesta.";
