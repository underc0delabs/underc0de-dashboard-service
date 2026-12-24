import { timingSafeEqual } from "node:crypto";
import { foroMcpConfigurado } from "../core/config.js";
import { IntelError, textoError } from "../core/errores.js";
import { CAMBIO_MAX_ACCIONES, type CambioTipo } from "../core/estados.js";
import { hoy } from "../core/fechas.js";
import { bbcodePeligroso } from "../core/bbcode.js";
import { phpJsonEncode } from "../core/phpJson.js";
import { mbSub, sha256 } from "../core/validar.js";
import { auditar, type IntelActor } from "./auditoria.js";
import { cacheVaciar } from "./cache.js";
import { recTransicion } from "./datos.js";
import { dbExec, dbInsertId, dbOne, dbTransaction, dbValue } from "./db.js";
import { foroMcp } from "./foroMcp.js";
import { puente } from "./puente.js";

/**
 * Cambios en el foro (agente implementador). Port de intel/cambios.php.
 *
 * Flujo: recomendación abierta (NEW, REVIEWED o APPROVED) → el agente arma una propuesta
 * (BORRADOR → PROPUESTO) con el antes/después exacto → un admin aprueba esa versión exacta
 * (huella) y el PANEL la aplica por el MCP del foro (en el Plan del mes, ambas cosas con un solo
 * clic) → se puede deshacer. Sin el clic de un admin nunca se toca el foro.
 *
 * Lista cerrada de acciones: editar título/texto del primer mensaje de un tema, descripción de
 * un foro y fijar/desfijar un tema. Nada más.
 *
 * Garantías:
 *  - El "antes" lo toma el panel del puente (sin caché), no el agente.
 *  - Antes de aplicar se verifica que el foro no cambió desde la propuesta (huella); si cambió,
 *    no se aplica nada.
 *  - Bloqueo atómico APROBADO → APLICANDO (un solo clic aplica) y → REVIRTIENDO.
 *  - Para deshacer se verifica que nadie editó después del cambio.
 *
 * Las funciones que en PHP devolvían ?string devuelven Promise<string | null> (null = salió bien).
 * Las que lanzaban InvalidArgumentException/RuntimeException lanzan IntelError.
 */

export type CambioAccion = {
  tipo: CambioTipo;
  objetivo: number;
  etiqueta: string;
  antes: Record<string, unknown>;
  despues: Record<string, unknown>;
  huella: string;
  motivo: string;
  id_msg?: number;
  url?: string;
  aplicada?: boolean;
  revertida?: boolean;
  huella_despues?: string;
};

export type Cambio = Record<string, any> & {
  id: number;
  recomendacion_id: number;
  estado: string;
  acciones: CambioAccion[];
  huella_propuesta: string | null;
  error: string | null;
};

/* ---------- Partes puras (testeables sin base ni red) ---------- */

/** Huella de una propuesta: sha256 de json_encode([tipo, objetivo, antes, despues, huella], JSON_UNESCAPED_UNICODE). */
export const cambioHuella = (acciones: CambioAccion[]): string =>
  sha256(phpJsonEncode(acciones.map((a) => [a.tipo, a.objetivo, a.antes, a.despues, a.huella]), { unescapedUnicode: true }));

/** Huella del estado "fijo" de un tema: sha256(json_encode(['fijo' => bool])). */
export const huellaFijo = (fijo: boolean): string => sha256(phpJsonEncode({ fijo: Boolean(fijo) }));

/** hash_equals: comparación en tiempo constante. */
export const mismaHuella = (a: unknown, b: unknown): boolean => {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Endpoint del puente con el texto original de un objetivo. */
export const endpointFuente = (tipo: string): "fuente_foro" | "fuente_tema" => (tipo === "descripcion_foro" ? "fuente_foro" : "fuente_tema");

/** Huella actual comparable con la guardada en la acción, a partir de la fuente del puente. */
export const huellaDeFuente = (tipo: string, f: Record<string, any>): string => (tipo === "fijar_tema" ? huellaFijo(Boolean(f.fijo)) : String(f.huella ?? ""));

const iguales = (a: unknown, b: unknown): boolean => phpJsonEncode(a) === phpJsonEncode(b);

/**
 * Arma la acción a partir de lo pedido por el agente y del original leído del foro.
 * Lanza IntelError con el mismo mensaje que el PHP si falta algo o no cambia nada.
 */
export const construirAccion = (
  d: { tipo: CambioTipo; objetivo_id: number; titulo?: string; cuerpo?: string; descripcion?: string; fijo?: boolean; motivo: string },
  f: Record<string, any>,
): CambioAccion => {
  const tipo = d.tipo;
  const obj = Number(d.objetivo_id);
  const def = (v: unknown) => v !== undefined && v !== null;
  let antes: Record<string, unknown>;
  let despues: Record<string, unknown>;
  let etiqueta: string;
  let extra: Record<string, unknown>;
  switch (tipo) {
    case "editar_tema":
      if (!def(d.titulo) && !def(d.cuerpo)) throw new IntelError("editar_tema necesita titulo y/o cuerpo.");
      antes = { titulo: f.titulo, cuerpo: f.cuerpo };
      despues = { titulo: def(d.titulo) ? d.titulo : f.titulo, cuerpo: def(d.cuerpo) ? String(d.cuerpo).replace(/\r/g, "") : f.cuerpo };
      etiqueta = f.titulo;
      extra = { id_msg: f.id_msg, url: f.url };
      break;
    case "descripcion_foro":
      if (!def(d.descripcion)) throw new IntelError("descripcion_foro necesita descripcion.");
      antes = { descripcion: f.descripcion };
      despues = { descripcion: String(d.descripcion).trim() };
      etiqueta = f.nombre;
      extra = {};
      break;
    default: // fijar_tema
      if (!def(d.fijo)) throw new IntelError("fijar_tema necesita fijo (true/false).");
      antes = { fijo: Boolean(f.fijo) };
      despues = { fijo: Boolean(d.fijo) };
      etiqueta = f.titulo;
      extra = { url: f.url };
  }
  if (iguales(antes, despues)) throw new IntelError("La acción no cambia nada respecto de lo que está publicado.");
  const peligros = tipo === "fijar_tema" ? [] : Object.values(despues).flatMap((v) => bbcodePeligroso(v));
  if (peligros.length) throw new IntelError(peligros.join(" "));
  return {
    tipo,
    objetivo: obj,
    etiqueta,
    antes,
    despues,
    huella: tipo === "fijar_tema" ? sha256(phpJsonEncode(antes)) : String(f.huella ?? ""),
    motivo: d.motivo,
    ...extra,
  } as CambioAccion;
};

/** Reglas para agregar una acción a una propuesta (estado, tope, duplicadas). */
export const validarNuevaAccion = (c: Pick<Cambio, "estado" | "acciones"> | null, tipo: string, objetivo: number): void => {
  if (!c || c.estado !== "BORRADOR") throw new IntelError("La propuesta no existe o ya fue enviada.");
  if (c.acciones.length >= CAMBIO_MAX_ACCIONES) throw new IntelError(`Máximo ${CAMBIO_MAX_ACCIONES} acciones por propuesta.`);
  for (const a of c.acciones) {
    if (a.tipo === tipo && a.objetivo === objetivo) {
      throw new IntelError(`Ya hay una acción ${tipo} para ${objetivo}: juntá los cambios en una sola.`);
    }
  }
};

/** ¿Se puede aplicar? (estado APROBADO y las acciones son exactamente las aprobadas). */
export const puedeAplicarse = (c: Pick<Cambio, "estado" | "acciones" | "huella_propuesta"> | null): boolean =>
  !!c && c.estado === "APROBADO" && cambioHuella(c.acciones) === c.huella_propuesta;

/** ¿La huella que vio el admin es la de la propuesta guardada? */
export const huellaAprobable = (c: Pick<Cambio, "acciones" | "huella_propuesta">, huella: string): boolean =>
  mismaHuella(c.huella_propuesta ?? "", huella) && cambioHuella(c.acciones) === huella;

/** Índices de las acciones aplicadas (las que se pueden deshacer). */
export const indicesAplicadas = (acciones: CambioAccion[]): number[] =>
  acciones.map((a, i) => (a.aplicada ? i : -1)).filter((i) => i >= 0);

/** Argumentos de la herramienta del MCP del foro para ejecutar una acción con estos valores. */
export const llamadaForo = (a: CambioAccion, valores: Record<string, any>, idCambio: number, verbo: string): [string, Record<string, unknown>] => {
  const razon = `Underc0de Intelligence: ${verbo} #${idCambio}`;
  switch (a.tipo) {
    case "editar_tema":
      return ["edit_post", { message_id: Number(a.id_msg), subject: valores.titulo, body: valores.cuerpo, reason: razon }];
    case "descripcion_foro":
      return ["update_board", { board_id: Number(a.objetivo), description: valores.descripcion }];
    default:
      return ["set_topic_state", { topic_id: Number(a.objetivo), sticky: Boolean(valores.fijo) }];
  }
};

/* ---------- Base y foro ---------- */

const msgDe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Texto original actual de un tema o foro, siempre sin caché. */
export const cambioFuente = async (tipo: string, objetivo: number): Promise<Record<string, any>> => {
  const endpoint = endpointFuente(tipo);
  await cacheVaciar({ endpoint });
  const res = await puente(endpoint, { id: objetivo });
  if (!res.ok) {
    throw new IntelError(
      res.error === "tema_no_encontrado" || res.error === "foro_no_encontrado"
        ? `No existe o no es público: ${tipo} ${objetivo}`
        : `No se pudo leer el foro: ${textoError(String(res.error))}`,
    );
  }
  return (tipo === "descripcion_foro" ? res.datos?.foro : res.datos?.tema) ?? {};
};

const parseAcciones = (s: unknown): CambioAccion[] => {
  if (typeof s !== "string" || s === "") return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** Fila + JSON crudo de las acciones (para condicionar el UPDATE a lo leído). */
const leerCambio = async (id: number): Promise<[Cambio, string] | null> => {
  const c = await dbOne<any>(`SELECT * FROM intel_cambios WHERE id = :id`, { id });
  if (!c) return null;
  return [{ ...c, acciones: parseAcciones(c.acciones) }, String(c.acciones ?? "")];
};

export const cambio = async (id: number): Promise<Cambio | null> => (await leerCambio(id))?.[0] ?? null;

/** El agente abre una propuesta para una recomendación abierta. Devuelve el id. */
export const cambioIniciar = async (
  d: { recomendacion_id: number; resumen: string; metrica_inicial: string; ventana_medicion?: string; guia_manual?: string },
  agente: string,
  _actor?: IntelActor,
): Promise<number> => {
  const estado = await dbValue<string>(`SELECT estado FROM intel_recomendaciones WHERE id = :id`, { id: d.recomendacion_id });
  if (!estado || !["NEW", "REVIEWED", "APPROVED"].includes(estado)) {
    throw new IntelError(`Solo se preparan cambios para recomendaciones abiertas (estado actual: ${estado || "no existe"}).`);
  }
  return dbTransaction(async (t) => {
    // Una propuesta abierta por recomendación: la anterior sin aprobar queda reemplazada.
    await dbExec(
      `UPDATE intel_cambios SET estado = 'RECHAZADO', motivo_rechazo = 'Reemplazada por una propuesta nueva.'
        WHERE recomendacion_id = :rec AND estado IN ('BORRADOR', 'PROPUESTO')`,
      { rec: d.recomendacion_id },
      t,
    );
    return dbInsertId(
      `INSERT INTO intel_cambios (recomendacion_id, resumen, acciones, guia_manual, metrica_inicial, ventana_medicion, propuesto_por)
       VALUES (:rec, :resumen, '[]', :guia, :metrica, :ventana, :agente)`,
      {
        rec: d.recomendacion_id,
        resumen: d.resumen,
        guia: d.guia_manual ?? null,
        metrica: d.metrica_inicial,
        ventana: d.ventana_medicion ?? null,
        agente: mbSub(agente, 0, 100),
      },
      t,
    );
  });
};

/** El agente agrega una acción. El "antes" lo lee el panel del foro. */
export const cambioAgregarAccion = async (d: {
  cambio_id: number;
  tipo: CambioTipo;
  objetivo_id: number;
  titulo?: string;
  cuerpo?: string;
  descripcion?: string;
  fijo?: boolean;
  motivo: string;
}): Promise<{ cambio_id: number; acciones: number; objetivo: string }> => {
  const leido = await leerCambio(Number(d.cambio_id));
  const obj = Number(d.objetivo_id);
  validarNuevaAccion(leido?.[0] ?? null, d.tipo, obj);
  const [c, previas] = leido!;
  const f = await cambioFuente(d.tipo, obj);
  const accion = construirAccion(d, f);
  const nuevas = [...c.acciones, accion];
  // Condicionado al JSON leído: dos agregados simultáneos no se pisan (el PHP podía perder uno).
  const n = await dbExec(`UPDATE intel_cambios SET acciones = :nuevas WHERE id = :id AND estado = 'BORRADOR' AND acciones = :previas`, {
    nuevas: JSON.stringify(nuevas),
    id: c.id,
    previas,
  });
  if (n !== 1) throw new IntelError("La propuesta cambió mientras tanto o ya fue enviada: volvé a intentar.");
  return { cambio_id: Number(c.id), acciones: nuevas.length, objetivo: accion.etiqueta };
};

/** El agente envía la propuesta a revisión humana. */
export const cambioEnviar = async (id: number, actor: IntelActor): Promise<{ cambio_id: number; estado: "PROPUESTO"; acciones: number }> => {
  const c = await cambio(id);
  if (!c || c.estado !== "BORRADOR") throw new IntelError("La propuesta no existe o ya fue enviada.");
  if (!c.acciones.length && String(c.guia_manual ?? "").trim() === "") {
    throw new IntelError("La propuesta está vacía: agregá acciones o una guía manual.");
  }
  const n = await dbExec(`UPDATE intel_cambios SET estado = 'PROPUESTO', huella_propuesta = :h WHERE id = :id AND estado = 'BORRADOR'`, {
    h: cambioHuella(c.acciones),
    id,
  });
  if (n !== 1) throw new IntelError("La propuesta no existe o ya fue enviada.");
  await auditar(actor, "cambio_propuesto", `#${id} rec #${c.recomendacion_id} · ${c.acciones.length} acciones`);
  return { cambio_id: id, estado: "PROPUESTO", acciones: c.acciones.length };
};

/** Aprobación humana de la versión exacta que vio el admin. */
export const cambioAprobar = async (id: number, huella: string, admin: string, actor: IntelActor): Promise<string | null> => {
  const c = await cambio(id);
  if (!c || c.estado !== "PROPUESTO") return "Solo se aprueban propuestas en estado PROPUESTO.";
  if (!huellaAprobable(c, String(huella ?? ""))) return "La propuesta cambió mientras la revisabas. Recargá y revisala de nuevo.";
  const n = await dbExec(
    `UPDATE intel_cambios SET estado = 'APROBADO', aprobado_por = :admin, aprobado_en = now()
      WHERE id = :id AND estado = 'PROPUESTO' AND huella_propuesta = :h`,
    { admin: mbSub(admin, 0, 100), id, h: huella },
  );
  if (n !== 1) return "La propuesta cambió mientras la revisabas.";
  await auditar(actor, "cambio_aprobado", `#${id}`);
  return null;
};

export const cambioRechazar = async (id: number, motivo: string, admin: string, actor: IntelActor): Promise<string | null> => {
  if (String(motivo ?? "").trim() === "") return "Indicá el motivo del rechazo.";
  const n = await dbExec(
    `UPDATE intel_cambios SET estado = 'RECHAZADO', motivo_rechazo = :motivo WHERE id = :id AND estado IN ('PROPUESTO', 'APROBADO')`,
    { motivo: mbSub(motivo, 0, 500), id },
  );
  if (n !== 1) return "Solo se rechazan propuestas pendientes o aprobadas sin aplicar.";
  await auditar(actor, "cambio_rechazado", `#${id} por ${admin}`);
  return null;
};

/** Plan del mes: aprobar la versión exacta que vio el admin y aplicarla, en un clic. */
export const cambioAprobarYAplicar = async (id: number, huella: string, admin: string, actor: IntelActor): Promise<string | null> =>
  (await cambioAprobar(id, huella, admin, actor)) ?? (await cambioAplicar(id, admin, actor));

/** Plan del mes: descartar la propuesta y su recomendación. */
export const cambioDescartar = async (id: number, admin: string, actor: IntelActor): Promise<string | null> => {
  const c = await cambio(id);
  const err = await cambioRechazar(id, "Descartado desde el Plan del mes.", admin, actor);
  if (err === null && c) {
    await recTransicion(Number(c.recomendacion_id), "REJECTED", { motivo_rechazo: "Descartada desde el Plan del mes." });
  }
  return err;
};

/** Ejecuta una acción en el foro con los valores dados ("despues" o, para deshacer, "antes"). */
const cambioEjecutar = async (a: CambioAccion, valores: Record<string, any>, idCambio: number, verbo: string): Promise<void> => {
  const [herramienta, args] = llamadaForo(a, valores, idCambio, verbo);
  const r = await foroMcp(herramienta, args);
  if (!r.ok) throw new IntelError(r.mensaje);
};

/** Estado actual comparable con la huella guardada. */
const cambioHuellaActual = async (a: CambioAccion): Promise<string> => huellaDeFuente(a.tipo, await cambioFuente(a.tipo, Number(a.objetivo)));

const FALTA_KEY = "Falta configurar INTEL_FORO_MCP_KEY (API key del MCP del foro).";

/** Aplica una propuesta APROBADA. Devuelve null si salió bien o el error. */
export const cambioAplicar = async (id: number, admin: string, actor: IntelActor): Promise<string | null> => {
  if (!foroMcpConfigurado()) return FALTA_KEY;
  const c = await cambio(id);
  if (!puedeAplicarse(c)) return "Solo se aplican propuestas aprobadas y sin modificaciones.";
  const n = await dbExec(`UPDATE intel_cambios SET estado = 'APLICANDO', error = NULL WHERE id = :id AND estado = 'APROBADO'`, { id });
  if (n !== 1) return "Este cambio ya se está aplicando o se aplicó.";
  await auditar(actor, "cambio_aplicar_inicio", `#${id}`);

  const acciones = c!.acciones.map((a) => ({ ...a }));
  const guardar = (estado: string, error: string | null) =>
    dbExec(
      `UPDATE intel_cambios SET estado = :estado, acciones = :acciones, error = :error,
              aplicado_en = CASE WHEN :estado = 'APLICADO' THEN now() ELSE aplicado_en END
        WHERE id = :id`,
      { estado, acciones: JSON.stringify(acciones), error: error === null ? null : mbSub(error, 0, 1000), id },
    );

  // 1) Nada cambió en el foro desde la propuesta.
  try {
    for (const a of acciones) {
      if (!mismaHuella(a.huella, await cambioHuellaActual(a))) {
        await guardar("FALLIDO", `El foro cambió desde la propuesta (${a.tipo} ${a.objetivo}). No se aplicó nada: pedí una propuesta nueva.`);
        return "El foro cambió desde la propuesta: no se aplicó nada.";
      }
    }
  } catch (e) {
    await guardar("APROBADO", null);
    return msgDe(e);
  }

  // 2) Aplicar en orden; si una falla, se detiene (las anteriores se pueden deshacer).
  for (let i = 0; i < acciones.length; i++) {
    const a = acciones[i];
    try {
      await cambioEjecutar(a, a.despues, id, "cambio");
      a.aplicada = true;
      a.huella_despues = await cambioHuellaActual(a);
    } catch (e) {
      const msg = `Falló ${a.tipo} ${a.objetivo}: ${mbSub(msgDe(e), 0, 400)}${i > 0 ? " Las acciones anteriores sí se aplicaron (se pueden deshacer)." : ""}`;
      await guardar("FALLIDO", msg);
      await auditar(actor, "cambio_aplicar_error", `#${id}: ${msg}`);
      return msg;
    }
  }
  await guardar("APLICADO", null);
  await auditar(actor, "cambio_aplicado", `#${id} · ${acciones.length} acciones`);

  // 3) La recomendación queda implementada, lista para medir.
  const rec = Number(c!.recomendacion_id);
  const extra = { fecha_implementacion: hoy(), metrica_inicial: c!.metrica_inicial, ventana_medicion: String(c!.ventana_medicion ?? "") };
  await recTransicion(rec, "APPROVED"); // si venía sin aprobar (Plan del mes)
  await recTransicion(rec, "IN_PROGRESS");
  await recTransicion(rec, "IMPLEMENTED", extra);
  return null;
};

/** Deshace las acciones aplicadas (en orden inverso), si nadie editó después. */
export const cambioRevertir = async (id: number, admin: string, actor: IntelActor): Promise<string | null> => {
  if (!foroMcpConfigurado()) return FALTA_KEY;
  const n = await dbExec(`UPDATE intel_cambios SET estado = 'REVIRTIENDO' WHERE id = :id AND estado IN ('APLICADO', 'FALLIDO')`, { id });
  if (n !== 1) return "Solo se deshacen cambios aplicados.";
  const c = (await cambio(id))!;
  const acciones = c.acciones.map((a) => ({ ...a }));
  const aplicadas = indicesAplicadas(acciones);
  const errorPrevio = c.error ? String(c.error) : null;
  const volver = (estado: string, error: string | null) =>
    dbExec(
      `UPDATE intel_cambios SET estado = :estado, acciones = :acciones, error = :error,
              revertido_en = CASE WHEN :estado = 'REVERTIDO' THEN now() ELSE revertido_en END
        WHERE id = :id`,
      { estado, acciones: JSON.stringify(acciones), error: error === null ? c.error ?? null : mbSub(error, 0, 1000), id },
    );
  const estadoPrevio = errorPrevio ? "FALLIDO" : "APLICADO";
  if (!aplicadas.length) {
    await volver(estadoPrevio, null);
    return "No hay acciones aplicadas para deshacer.";
  }
  try {
    for (const i of aplicadas) {
      if (!mismaHuella(acciones[i].huella_despues ?? "", await cambioHuellaActual(acciones[i]))) {
        await volver(estadoPrevio, null);
        return `Alguien editó "${acciones[i].etiqueta}" después del cambio: no se deshizo nada para no pisar esa edición.`;
      }
    }
  } catch (e) {
    await volver(estadoPrevio, null);
    return msgDe(e);
  }
  for (const i of [...aplicadas].reverse()) {
    try {
      await cambioEjecutar(acciones[i], acciones[i].antes, id, "se deshace el cambio");
      acciones[i].aplicada = false;
      acciones[i].revertida = true;
    } catch (e) {
      const msg = `No se pudo deshacer ${acciones[i].tipo} ${acciones[i].objetivo}: ${mbSub(msgDe(e), 0, 400)}`;
      await volver("FALLIDO", msg);
      return msg;
    }
  }
  await volver("REVERTIDO", null);
  await auditar(actor, "cambio_revertido", `#${id} por ${admin}`);
  return null;
};
