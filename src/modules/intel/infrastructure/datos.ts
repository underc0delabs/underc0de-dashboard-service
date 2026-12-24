import type { Transaction } from "sequelize";
import {
  BORRADOR_EDITABLE,
  BORRADOR_TRANSICIONES,
  REC_TRANSICIONES,
  type BorradorEstado,
  type QuienBorrador,
  type RecEstado,
} from "../core/estados.js";
import { huella, mbSub } from "../core/validar.js";
import { dbExec, dbInsertId, dbOne, dbRows, dbTransaction, dbValue } from "./db.js";
import { redaccionProblemas } from "./redaccion.js";

/**
 * Datos de Intelligence: ejecuciones de agentes, recomendaciones, oportunidades, borradores
 * (máquina de estados + historial) e informes. Lo usan el servidor MCP, los agentes y el panel.
 * Port de intel/datos.php: mismas reglas, mismos mensajes. Las funciones que fallan por una regla
 * devuelven el mensaje (string) o null si salió bien, como el PHP.
 */

/* ---------- Ejecuciones de agentes ---------- */

export const ejecucionIniciar = (d: { agente: string; tarea?: string }): Promise<number> =>
  dbInsertId(`INSERT INTO intel_ejecuciones (agente, tarea, estado, inicio) VALUES (:agente, :tarea, 'en_curso', now())`, {
    agente: d.agente,
    tarea: d.tarea ?? "",
  });

export const ejecucionFinalizar = async (d: { id: number; estado: string; resumen?: string; error?: string }): Promise<boolean> =>
  (await dbExec(
    `UPDATE intel_ejecuciones SET estado = :estado, resumen = :resumen, error = :error, fin = now()
      WHERE id = :id AND estado = 'en_curso'`,
    { estado: d.estado, resumen: d.resumen ?? null, error: d.error ?? null, id: d.id },
  )) === 1;

/* ---------- Recomendaciones ---------- */

/** Crea una recomendación; si ya existe una igual (mismo agente y título), no duplica. */
export const recCrear = async (d: Record<string, any>): Promise<{ id: number; duplicada: boolean; estado: string }> => {
  const h = huella(d.agente, d.titulo);
  const ya = await dbOne<{ id: number; estado: string }>(`SELECT id, estado FROM intel_recomendaciones WHERE huella = :h`, { h });
  if (ya) return { id: Number(ya.id), duplicada: true, estado: ya.estado };
  const id = await dbInsertId(
    `INSERT INTO intel_recomendaciones (agente, ejecucion_id, titulo, problema, evidencia, impacto, esfuerzo, confianza, accion,
        responsable, prioridad, metrica_exito, validacion, huella)
     VALUES (:agente, :ejecucion_id, :titulo, :problema, :evidencia, :impacto, :esfuerzo, :confianza, :accion,
        :responsable, :prioridad, :metrica_exito, :validacion, :huella)`,
    {
      agente: d.agente,
      ejecucion_id: d.ejecucion_id ?? null,
      titulo: d.titulo,
      problema: d.problema,
      evidencia: d.evidencia,
      impacto: d.impacto ?? "",
      esfuerzo: d.esfuerzo,
      confianza: d.confianza,
      accion: d.accion,
      responsable: d.responsable ?? null,
      prioridad: d.prioridad,
      metrica_exito: d.metrica_exito,
      validacion: d.validacion ?? "",
      huella: h,
    },
  );
  return { id, duplicada: false, estado: "NEW" };
};

const ORDEN_REC = `CASE estado WHEN 'NEW' THEN 1 WHEN 'REVIEWED' THEN 2 WHEN 'APPROVED' THEN 3 WHEN 'IN_PROGRESS' THEN 4
  WHEN 'IMPLEMENTED' THEN 5 WHEN 'MEASURED' THEN 6 WHEN 'REJECTED' THEN 7 ELSE 8 END`;

export const recListar = async (
  f: { estado?: string; agente?: string; agentes?: string[] } = {},
  limite = 50,
  offset = 0,
): Promise<{ filas: any[]; total: number }> => {
  const cond: string[] = [];
  const rep: Record<string, unknown> = {};
  if (f.estado) {
    cond.push("estado = :estado");
    rep.estado = f.estado;
  }
  if (f.agente) {
    cond.push("agente = :agente");
    rep.agente = f.agente;
  }
  if (f.agentes && f.agentes.length) {
    cond.push("agente IN (:agentes)");
    rep.agentes = f.agentes;
  }
  const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
  const filas = await dbRows(
    `SELECT * FROM intel_recomendaciones ${where} ORDER BY ${ORDEN_REC}, prioridad DESC, id DESC
      LIMIT ${Math.max(0, Math.floor(limite))} OFFSET ${Math.max(0, Math.floor(offset))}`,
    rep,
  );
  const total = Number(await dbValue(`SELECT COUNT(*) FROM intel_recomendaciones ${where}`, rep));
  return { filas, total };
};

export const recObtener = (id: number) => dbOne(`SELECT * FROM intel_recomendaciones WHERE id = :id`, { id });

const REC_CAMPOS_EXTRA = [
  "motivo_rechazo",
  "metrica_inicial",
  "fecha_implementacion",
  "objetivo",
  "ventana_medicion",
  "resultado",
  "variacion",
  "confianza_resultado",
  "factores_externos",
] as const;

/**
 * Cambia el estado de una recomendación respetando el ciclo de vida. Devuelve null o el error.
 * extra: motivo_rechazo, metrica_inicial, fecha_implementacion, objetivo, ventana_medicion,
 * resultado, variacion, confianza_resultado, factores_externos.
 */
export const recTransicion = async (id: number, nuevo: string, extra: Record<string, unknown> = {}): Promise<string | null> => {
  const actual = (await dbValue<string>(`SELECT estado FROM intel_recomendaciones WHERE id = :id`, { id })) as RecEstado | null;
  if (actual === null) return "La recomendación no existe.";
  if (!(REC_TRANSICIONES[actual] ?? []).includes(nuevo as RecEstado)) return `No se puede pasar de ${actual} a ${nuevo}.`;
  const txt = (k: string) => String(extra[k] ?? "").trim();
  if (nuevo === "REJECTED" && txt("motivo_rechazo") === "") return "Indicá el motivo del rechazo.";
  if (nuevo === "IMPLEMENTED" && (!extra.fecha_implementacion || txt("metrica_inicial") === "")) {
    return "Para marcarla como implementada indicá la fecha y la métrica inicial.";
  }
  if (nuevo === "MEASURED" && txt("resultado") === "") return "Para cerrarla indicá el resultado observado.";
  const sets = ["estado = :nuevo"];
  const rep: Record<string, unknown> = { nuevo, id, actual };
  for (const c of REC_CAMPOS_EXTRA) {
    if (Object.prototype.hasOwnProperty.call(extra, c) && extra[c] !== "" && extra[c] !== undefined && extra[c] !== null) {
      sets.push(`${c} = :${c}`);
      rep[c] = mbSub(String(extra[c]), 0, 500);
    }
  }
  const n = await dbExec(`UPDATE intel_recomendaciones SET ${sets.join(", ")} WHERE id = :id AND estado = :actual`, rep);
  return n === 1 ? null : "La recomendación cambió mientras tanto; recargá la página.";
};

/* ---------- Oportunidades de contenido ---------- */

export const opCrear = async (d: Record<string, any>, agente: string): Promise<{ id: number; duplicada: boolean }> => {
  const h = huella(d.palabra_clave);
  const ya = await dbValue<number>(`SELECT id FROM intel_oportunidades WHERE huella = :h`, { h });
  if (ya) return { id: Number(ya), duplicada: true };
  const id = await dbInsertId(
    `INSERT INTO intel_oportunidades (titulo, categoria, palabra_clave, secundarias, intencion, evidencia, competencia, relacionado,
        justificacion, prioridad, agente, fecha_investigacion, huella)
     VALUES (:titulo, :categoria, :palabra_clave, :secundarias, :intencion, :evidencia, :competencia, :relacionado,
        :justificacion, :prioridad, :agente, CURRENT_DATE, :huella)`,
    {
      titulo: d.titulo,
      categoria: d.categoria ?? "",
      palabra_clave: d.palabra_clave,
      secundarias: (d.secundarias ?? []).join(", "),
      intencion: d.intencion,
      evidencia: d.evidencia,
      competencia: d.competencia ?? null,
      relacionado: d.relacionado ?? null,
      justificacion: d.justificacion,
      prioridad: d.prioridad,
      agente: mbSub(agente, 0, 40),
      huella: h,
    },
  );
  return { id, duplicada: false };
};

/* ---------- Borradores ---------- */

export const borradorHistorial = (
  id: number,
  usuario: string,
  accion: string,
  desde: string | null,
  hasta: string | null,
  version: number,
  detalle = "",
  t?: Transaction,
) =>
  dbExec(
    `INSERT INTO intel_borrador_historial (borrador_id, usuario, accion, estado_desde, estado_hasta, version, detalle)
     VALUES (:id, :usuario, :accion, :desde, :hasta, :version, :detalle)`,
    { id, usuario: mbSub(usuario, 0, 50), accion, desde, hasta, version, detalle: mbSub(detalle, 0, 500) },
    t,
  );

export const borrador = (id: number): Promise<any | null> => dbOne(`SELECT * FROM intel_borradores WHERE id = :id`, { id });

export const borradorCrear = (d: Record<string, any>, autor: string): Promise<number> =>
  dbTransaction(async (t) => {
    const id = await dbInsertId(
      `INSERT INTO intel_borradores (oportunidad_id, titulo, contenido, board_id, fuentes, estado, creado_por)
       VALUES (:oportunidad_id, :titulo, :contenido, :board_id, :fuentes, 'DRAFT', :autor)`,
      {
        oportunidad_id: d.oportunidad_id ?? null,
        titulo: d.titulo,
        contenido: d.contenido,
        board_id: d.board_id ?? null,
        fuentes: d.fuentes ?? null,
        autor: mbSub(autor, 0, 50),
      },
      t,
    );
    if (d.oportunidad_id) {
      await dbExec(`UPDATE intel_oportunidades SET estado = 'en_borrador' WHERE id = :id`, { id: d.oportunidad_id }, t);
    }
    await borradorHistorial(id, autor, "crear", null, "DRAFT", 1, "", t);
    return id;
  });

/** Edición de contenido: sube la versión y, si estaba revisado, invalida esa revisión. */
export const borradorEditar = async (d: Record<string, any>, autor: string): Promise<string | null> => {
  const b = await borrador(Number(d.id));
  if (!b) return "El borrador no existe.";
  if (!BORRADOR_EDITABLE.includes(b.estado)) return `El borrador está en estado ${b.estado} y ya no se puede editar.`;
  const campos: string[] = [];
  const rep: Record<string, unknown> = { id: b.id, version: b.version, estado: b.estado };
  for (const c of ["titulo", "contenido", "board_id", "fuentes"]) {
    if (Object.prototype.hasOwnProperty.call(d, c)) {
      campos.push(`${c} = :${c}`);
      rep[c] = d[c];
    }
  }
  if (!campos.length) return "No hay cambios.";
  const n = await dbExec(`UPDATE intel_borradores SET ${campos.join(", ")}, version = version + 1 WHERE id = :id AND version = :version AND estado = :estado`, rep);
  if (n !== 1) return "Otra persona o agente modificó el borrador; recargá y volvé a intentar.";
  const nueva = Number(b.version) + 1;
  const cambiados = Object.keys(d).filter((k) => k !== "id");
  await borradorHistorial(Number(b.id), autor, "editar", b.estado, b.estado, nueva, `campos: ${cambiados.join(", ")}`);
  // Un cambio después de la revisión invalida esa revisión: vuelve a DRAFT.
  if (b.estado === "REVIEW" || b.estado === "READY_FOR_APPROVAL") {
    const n2 = await dbExec(`UPDATE intel_borradores SET estado = 'DRAFT' WHERE id = :id AND estado = :estado AND version = :version`, {
      id: b.id,
      estado: b.estado,
      version: nueva,
    });
    if (n2 === 1) await borradorHistorial(Number(b.id), autor, "estado", b.estado, "DRAFT", nueva, "editado después de la revisión: requiere nueva revisión");
  }
  return null;
};

/** Columnas que una transición puede escribir además del estado (lista cerrada). */
const BORRADOR_EXTRA = ["aprobado_por", "aprobado_en", "version_aprobada", "topic_id", "url_publicada", "publicado_en", "error", "clave_publicacion"];

/**
 * Cambio de estado con control de permisos ('agente' | 'admin' | 'sistema') y de concurrencia
 * (UPDATE condicionado al estado actual). Devuelve null o el error.
 */
export const borradorTransicion = async (
  id: number,
  nuevo: string,
  quien: QuienBorrador,
  usuario: string,
  detalle = "",
  extra: Record<string, unknown> = {},
): Promise<string | null> => {
  const b = await borrador(id);
  if (!b) return "El borrador no existe.";
  const permitido = BORRADOR_TRANSICIONES[b.estado as BorradorEstado]?.[nuevo as BorradorEstado];
  if (!permitido) return `No se puede pasar de ${b.estado} a ${nuevo}.`;
  if (permitido !== quien && !(quien === "admin" && permitido === "agente")) return `Solo un ${permitido} puede pasar el borrador a ${nuevo}.`;
  const sets = ["estado = :nuevo"];
  const rep: Record<string, unknown> = { nuevo, id, actual: b.estado };
  for (const [c, v] of Object.entries(extra)) {
    if (!BORRADOR_EXTRA.includes(c)) throw new Error(`Columna no permitida: ${c}`);
    sets.push(`${c} = :x_${c}`);
    rep[`x_${c}`] = v instanceof Date ? v : v;
  }
  const n = await dbExec(`UPDATE intel_borradores SET ${sets.join(", ")} WHERE id = :id AND estado = :actual`, rep);
  if (n !== 1) return "El borrador cambió mientras tanto; recargá la página.";
  await borradorHistorial(id, usuario, "estado", b.estado, nuevo, Number(b.version), detalle);
  return null;
};

/** Revisión del agente revisor: aprueba técnicamente o devuelve al redactor. */
export const borradorRevisar = async (d: { id: number; aprobado: boolean; observaciones: string }, agente: string): Promise<string | null> => {
  let b = await borrador(Number(d.id));
  if (!b) return "El borrador no existe.";
  if (b.estado === "DRAFT") {
    const err = await borradorTransicion(Number(b.id), "REVIEW", "agente", agente, "inicio de revisión");
    if (err) return err;
    b = await borrador(Number(d.id));
  } else if (b.estado !== "REVIEW") {
    return `Solo se revisan borradores en DRAFT o REVIEW (estado actual: ${b.estado}).`;
  }
  if (d.aprobado) {
    const problemas = await redaccionProblemas(b);
    if (problemas.length) {
      return `No se puede aprobar todavía (devolvelo al redactor con aprobado=false e incluí esto):\n- ${problemas.join("\n- ")}`;
    }
  }
  await dbExec(`UPDATE intel_borradores SET revision = :rev WHERE id = :id`, { rev: d.observaciones, id: b.id });
  return borradorTransicion(
    Number(b.id),
    d.aprobado ? "READY_FOR_APPROVAL" : "DRAFT",
    "agente",
    agente,
    d.aprobado ? "revisión técnica aprobada" : "revisión: requiere cambios",
  );
};

/* ---------- Informes ---------- */

/** Guarda (o reemplaza) el informe del período. Devuelve el id. ON DUPLICATE KEY → UPDATE + INSERT. */
export const informeGuardar = (tipo: string, desde: string, hasta: string, datos: unknown, alertas: unknown, por: string): Promise<number> =>
  dbTransaction(async (t) => {
    const rep = { tipo, desde, hasta, datos: JSON.stringify(datos), alertas: JSON.stringify(alertas), por: mbSub(por, 0, 50) };
    const n = await dbExec(
      `UPDATE intel_informes SET datos = :datos, alertas = :alertas, generado_en = now(), generado_por = :por
        WHERE tipo = :tipo AND desde = :desde AND hasta = :hasta`,
      rep,
      t,
    );
    if (n === 0) {
      await dbExec(
        `INSERT INTO intel_informes (tipo, desde, hasta, datos, alertas, generado_en, generado_por)
         VALUES (:tipo, :desde, :hasta, :datos, :alertas, now(), :por)`,
        rep,
        t,
      );
    }
    return Number(await dbValue(`SELECT id FROM intel_informes WHERE tipo = :tipo AND desde = :desde AND hasta = :hasta`, rep, t));
  });

const parseJson = (s: unknown, def: unknown) => {
  if (typeof s !== "string" || s === "") return def;
  try {
    return JSON.parse(s);
  } catch {
    return def;
  }
};

/** Fila de informe con datos y alertas ya decodificados (fechas como 'YYYY-MM-DD'). */
export const informeDecodificar = (f: any) =>
  f
    ? {
        ...f,
        desde: fechaSql(f.desde),
        hasta: fechaSql(f.hasta),
        datos: parseJson(f.datos, null),
        alertas: parseJson(f.alertas, []) || [],
      }
    : null;

export const informeUltimo = async (tipo: string) =>
  informeDecodificar(await dbOne(`SELECT * FROM intel_informes WHERE tipo = :tipo ORDER BY hasta DESC, id DESC LIMIT 1`, { tipo }));

export const informePorId = async (id: number) => informeDecodificar(await dbOne(`SELECT * FROM intel_informes WHERE id = :id`, { id }));

/** DATE de Postgres (string o Date según el driver) → 'YYYY-MM-DD'. */
export const fechaSql = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
