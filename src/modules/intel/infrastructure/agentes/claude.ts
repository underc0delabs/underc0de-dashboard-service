import { intelConfig } from "../../core/config.js";
import { esErrorMostrable, IntelError } from "../../core/errores.js";
import { AGENTES } from "../../core/estados.js";
import { hoy, horaLocal } from "../../core/fechas.js";
import { esObjetoPlano, mbLen, mbSub, validar, type ObjectSchema } from "../../core/validar.js";
import { auditar, type IntelActor } from "../auditoria.js";
import { dbExec, dbValue } from "../db.js";
import { http_ } from "../http.js";
import { mdLeer } from "./definiciones.js";

/**
 * Underc0de Intelligence: agentes ejecutados con la API de Claude (Messages API por HTTP directo,
 * sin SDK). Port 1:1 de intel/claude.php.
 *
 * - Las definiciones de agentes y tareas son las mismas que usa Claude Code (src/modules/intel/agentes/).
 * - Las herramientas son las del servidor MCP del panel (mcpHerramientas()), ejecutadas en el mismo
 *   proceso con la misma validación y auditoría. Ninguna publica.
 * - El orquestador delega en subagentes con `delegar_subagente`.
 * - Corre solo en el proceso aparte src/jobs/intelWorker.ts: el panel solo encola trabajos.
 * - Tope de costo por ejecución (INTEL_AGENTES_TOPE_USD) y por mes (INTEL_AGENTES_MENSUAL_USD, ver trabajos.ts).
 *
 * Nunca se loguea la API key (solo viaja en el header x-api-key).
 */

export const CLAUDE_VERSION_API = "2026-10-21";
export const CLAUDE_BETA = "server-side-fallback-2026-07-01";
export const CLAUDE_MAX_TOKENS = 16000;
export const CLAUDE_MAX_RESULTADO = 40000; // caracteres por resultado de herramienta
export const CLAUDE_TURNOS_ORQ = 40; // llamadas a la API del orquestador
export const CLAUDE_TURNOS_SUB = 30; // llamadas a la API por subagente
export const CLAUDE_TURNOS_JOB = 220; // llamadas a la API por trabajo, en total
export const CLAUDE_REGISTRO_MAX = 400; // líneas del registro paso a paso

/** Precios USD por millón de tokens: entrada, salida, escritura de caché, lectura de caché. */
export const CLAUDE_PRECIOS: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4.0, 20.0, 5.0, 0.2],
  "claude-sonnet-5-5": [2.0, 10.0, 2.5, 0.2],
  "claude-haiku-5-5": [0.1, 0.5, 0.125, 0.01],
  "claude-fable-5-1": [10.0, 50.0, 12.5, 0.25],
};
export const CLAUDE_PRECIO_BUSQUEDA = 0.01; // USD por búsqueda web

const REINTENTABLES = [408, 409, 429, 500, 502, 503, 504, 529];

/* ---------- Tipos ---------- */

/** Contrato de mcpHerramientas() (infrastructure/mcp/herramientas.ts). */
export type HerramientaMcp = {
  descripcion: string;
  esquema: ObjectSchema;
  escribe: boolean;
  fn: (args: Record<string, any>, ctx: { agente: string; actor: IntelActor }) => unknown | Promise<unknown>;
};
export type HerramientasMcp = Record<string, HerramientaMcp>;

/** Definición de herramienta tal como se manda a la API. */
export type ToolDef = Record<string, any> & { name: string; type?: string };

/** Fila de intel_agente_trabajos que se ejecuta. */
export type TrabajoFila = { id: number; tarea: string; argumento: string | null; modelo: string | null };

/** Acceso a la base del ejecutor, inyectable en los tests. */
export type AgentesDb = {
  /** Guarda el avance y devuelve el estado actual del trabajo (para ver si lo están cancelando). */
  guardarAvance(ctx: TrabajoCtx): Promise<string | null>;
  finalizarOk(ctx: TrabajoCtx, resultado: string): Promise<void>;
  finalizarError(ctx: TrabajoCtx, estado: "ERROR" | "CANCELADO", mensaje: string): Promise<void>;
  /** Cierra las intel_ejecuciones que quedaron en_curso desde `desde`. */
  cerrarEjecuciones(desde: Date): Promise<void>;
};

export type AgentesDeps = {
  db: AgentesDb;
  mcp: HerramientasMcp;
  auditar: (actor: IntelActor, accion: string, detalle?: string) => Promise<void>;
  /** Espera entre reintentos (los tests la reemplazan). */
  dormir: (segundos: number) => Promise<void>;
  /** Lee una definición .md (los tests la reemplazan). */
  leerMd: (relativo: string) => [Record<string, string>, string];
  ahora: () => Date;
};

export type TrabajoCtx = {
  id: number;
  tarea: string;
  modelo: string;
  tope: number;
  llamadas: number;
  tokens_entrada: number;
  tokens_salida: number;
  tokens_cache: number;
  costo: number;
  registro: string[];
  progreso: string;
  actor: IntelActor;
  deps: AgentesDeps;
};

/** Corte por cancelación del admin (el trabajo termina CANCELADO). */
export class TrabajoCancelado extends IntelError {
  constructor(m: string) {
    super(m, 409);
    this.name = "TrabajoCancelado";
  }
}
/** Corte por tope de costo o de pasos (el trabajo termina ERROR con el mensaje). */
export class TrabajoTope extends IntelError {
  constructor(m: string) {
    super(m, 409);
    this.name = "TrabajoTope";
  }
}

/* ---------- Dependencias reales ---------- */

export const agentesDbReal: AgentesDb = {
  async guardarAvance(ctx) {
    await dbExec(
      `UPDATE intel_agente_trabajos SET progreso = :progreso, llamadas_api = :llamadas, tokens_entrada = :te,
              tokens_salida = :ts, tokens_cache = :tc, costo_usd = :costo, registro = :registro WHERE id = :id`,
      { ...contadores(ctx), progreso: ctx.progreso },
    );
    return (await dbValue<string>(`SELECT estado FROM intel_agente_trabajos WHERE id = :id`, { id: ctx.id })) ?? null;
  },
  async finalizarOk(ctx, resultado) {
    await dbExec(
      `UPDATE intel_agente_trabajos SET estado = 'OK', fin = now(), resultado = :resultado, progreso = 'terminado',
              llamadas_api = :llamadas, tokens_entrada = :te, tokens_salida = :ts, tokens_cache = :tc, costo_usd = :costo,
              registro = :registro WHERE id = :id`,
      { ...contadores(ctx), resultado },
    );
  },
  async finalizarError(ctx, estado, mensaje) {
    await dbExec(
      `UPDATE intel_agente_trabajos SET estado = :estado, fin = now(), error = :error, llamadas_api = :llamadas,
              tokens_entrada = :te, tokens_salida = :ts, tokens_cache = :tc, costo_usd = :costo, registro = :registro
        WHERE id = :id`,
      { ...contadores(ctx), estado, error: mensaje },
    );
  },
  async cerrarEjecuciones(desde) {
    await dbExec(
      `UPDATE intel_ejecuciones SET estado = 'error', error = 'Interrumpida: el trabajo del panel terminó sin cerrarla.', fin = now()
        WHERE estado = 'en_curso' AND inicio >= :desde`,
      { desde },
    );
  },
};

const contadores = (ctx: TrabajoCtx) => ({
  id: ctx.id,
  llamadas: ctx.llamadas,
  te: ctx.tokens_entrada,
  ts: ctx.tokens_salida,
  tc: ctx.tokens_cache,
  costo: Math.round(ctx.costo * 1e4) / 1e4,
  registro: ctx.registro.join("\n"),
});

export const dormirReal = (segundos: number) => new Promise<void>((r) => setTimeout(r, segundos * 1000));

/* ---------- Herramientas y entorno ---------- */

/**
 * Traduce la lista de herramientas de un agente (formato Claude Code) a las herramientas de la API:
 * MCP del panel, web y delegación.
 */
export const claudeHerramientas = (lista: string, mcp: HerramientasMcp, esOrquestador: boolean): ToolDef[] => {
  const nombres = lista
    .split(",")
    .map((n) => n.trim().split("mcp__underc0de-intel__").join(""))
    .filter((n) => n !== "" && n !== "0");
  const tools = new Set<string>();
  const web = new Set<string>();
  const tiene = (n: string) => Object.prototype.hasOwnProperty.call(mcp, n);
  for (const n of nombres) {
    if (n === "*") {
      for (const nombre of Object.keys(mcp)) tools.add(nombre);
    } else if (n === "WebSearch" || n === "WebFetch") {
      web.add(n);
    } else if (tiene(n)) {
      tools.add(n);
    }
  }
  const def: ToolDef[] = [];
  for (const nombre of tools) {
    const { descripcion, esquema } = mcp[nombre];
    // Como `$esquema + ['properties' => {}]` del PHP: properties vacío solo si el esquema no lo trae.
    const input_schema = esquema.properties ? { ...esquema } : { ...esquema, properties: {} };
    def.push({ name: nombre, description: descripcion, input_schema });
  }
  if (esOrquestador) {
    def.push({
      name: "delegar_subagente",
      description:
        'Delega una tarea en un subagente especializado (equivale a Agent/Task de Claude Code). El subagente NO ve esta conversación: pasale en "instrucciones" el período exacto, las fuentes disponibles, los ids de ejecución y todo el contexto que necesite. Devuelve su resumen final.',
      input_schema: {
        type: "object",
        properties: {
          agente: { type: "string", enum: Object.keys(AGENTES) },
          instrucciones: { type: "string", maxLength: 20000 },
        },
        required: ["agente", "instrucciones"],
        additionalProperties: false,
      },
    });
  }
  if (web.has("WebSearch")) def.push({ type: "web_search_20260209", name: "web_search", max_uses: 8 });
  if (web.has("WebFetch")) def.push({ type: "web_fetch_20260209", name: "web_fetch", max_uses: 8, max_content_tokens: 20000 });
  return def;
};

export const claudeEntorno = (esOrquestador: boolean, ahora: Date = new Date()): string => {
  let t =
    "\n\n## Entorno de ejecución\n\nEstás corriendo dentro del panel de Underc0de con la API de Claude, no en Claude Code: no hay archivos, terminal ni otras herramientas que las que tenés. " +
    `Las herramientas del MCP del panel se llaman sin prefijo (por ejemplo \`forum_get_overview\`). Hoy es ${hoy(ahora)} (America/Argentina/Buenos_Aires). ` +
    "Cuando una instrucción mencione `agentes/CLAUDE.md`, se refiere a las reglas que tenés al principio.";
  if (esOrquestador) {
    t +=
      ' Para usar un subagente llamá a `delegar_subagente` (es el equivalente de Agent/Task). Tu respuesta final es lo que va a leer el admin en el panel: escribila en Markdown simple, siguiendo la "Salida final" de la tarea.';
  } else {
    t += ' Tu respuesta final vuelve al orquestador: seguí el "Contrato de salida" de tu archivo.';
  }
  return t;
};

/* ---------- Cliente de la Messages API ---------- */

/**
 * Hace un pedido a la Messages API con reintentos (408, 409, 429, 5xx, 529, conexión).
 * Devuelve la respuesta parseada; su `content` se reenvía tal cual (incluye bloques de razonamiento y firmas).
 */
export const claudePedir = async (cuerpo: Record<string, unknown>, dormir: (s: number) => Promise<void> = dormirReal): Promise<any> => {
  let json: string;
  try {
    json = JSON.stringify(cuerpo);
  } catch {
    throw new IntelError("No se pudo armar el pedido a Claude.", 500);
  }
  let ultimo = "";
  const intentos = 5;
  for (let intento = 0; intento < intentos; intento++) {
    const r = await http_.pedir(intelConfig.claudeUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": intelConfig.claudeApiKey(),
        "anthropic-version": CLAUDE_VERSION_API,
        "anthropic-beta": CLAUDE_BETA,
      },
      body: json,
      timeoutMs: 600_000,
      maxBytes: 64 * 1024 * 1024,
      permitirHttp: intelConfig.permitirHttp(),
    });
    if (r.status === 0) {
      ultimo = `sin conexión con la API de Claude (${r.error ?? "error de red"})`;
    } else {
      let datos: any = null;
      try {
        datos = JSON.parse(r.body);
      } catch {
        datos = null;
      }
      const esObjeto = typeof datos === "object" && datos !== null;
      if (r.status === 200 && esObjeto && !r.cortado) return datos;
      const mensaje = esObjeto && datos.error && typeof datos.error.message === "string" ? datos.error.message : "";
      ultimo = `HTTP ${r.status}${mensaje !== "" ? `: ${mbSub(mensaje, 0, 300)}` : ""}`;
      if (!REINTENTABLES.includes(r.status)) {
        const amigable =
          ({
            401: "la API key de Claude no es válida",
            403: "la API key de Claude no tiene permiso para este modelo",
            404: "el modelo configurado no existe",
          } as Record<number, string>)[r.status] ?? "la API de Claude rechazó el pedido";
        throw new IntelError(`${amigable} (${ultimo})`, 502);
      }
    }
    if (intento === intentos - 1) break; // el PHP dormía también después del último intento
    const ra = r.headers["retry-after"];
    const espera = ra !== undefined && /^\d+$/.test(ra) ? Math.min(120, Number(ra)) : Math.min(120, 5 * 2 ** intento);
    await dormir(espera);
  }
  throw new IntelError(`La API de Claude no respondió después de varios intentos: ${ultimo}`, 502);
};

/* ---------- Ejecución de un trabajo ---------- */

/** Registra uso y costo de una respuesta en el contexto del trabajo. */
export const claudeContabilizar = (ctx: TrabajoCtx, resp: any): void => {
  const u = (resp && typeof resp.usage === "object" && resp.usage) || {};
  const precio = CLAUDE_PRECIOS[String(resp?.model ?? "")] ?? CLAUDE_PRECIOS[ctx.modelo] ?? CLAUDE_PRECIOS["claude-opus-5-5"];
  const int = (v: unknown) => Math.trunc(Number(v) || 0);
  const ent = int(u.input_tokens);
  const sal = int(u.output_tokens);
  const esc = int(u.cache_creation_input_tokens);
  const lec = int(u.cache_read_input_tokens);
  const busq = int(u.server_tool_use?.web_search_requests);

  ctx.llamadas++;
  ctx.tokens_entrada += ent + esc + lec;
  ctx.tokens_salida += sal;
  ctx.tokens_cache += lec;
  ctx.costo += (ent * precio[0] + sal * precio[1] + esc * precio[2] + lec * precio[3]) / 1e6 + busq * CLAUDE_PRECIO_BUSQUEDA;
};

export const trabajoLog = (ctx: TrabajoCtx, quien: string, texto: string, progreso = false): void => {
  const linea = `[${horaLocal(ctx.deps.ahora())}] ${quien}: ${mbSub(texto, 0, 400).replace(/\s+/gu, " ")}`;
  ctx.registro.push(linea);
  if (ctx.registro.length > CLAUDE_REGISTRO_MAX) ctx.registro.splice(0, ctx.registro.length - CLAUDE_REGISTRO_MAX);
  if (progreso) ctx.progreso = mbSub(`${quien}: ${texto}`, 0, 250);
};

/** Guarda el avance y revisa cancelación y topes. */
export const trabajoGuardarAvance = async (ctx: TrabajoCtx): Promise<void> => {
  const estado = await ctx.deps.db.guardarAvance(ctx);
  if (estado === "CANCELANDO") throw new TrabajoCancelado("Cancelado por un admin.");
  if (ctx.costo >= ctx.tope) {
    throw new TrabajoTope(`Se alcanzó el tope de costo por ejecución (US$ ${ctx.tope.toFixed(2)}).`);
  }
  if (ctx.llamadas >= CLAUDE_TURNOS_JOB) throw new TrabajoTope("Se alcanzó el máximo de llamadas a la API por ejecución.");
};

export const trabajoCercaTope = (ctx: TrabajoCtx): boolean => ctx.costo >= 0.8 * ctx.tope;

const aJson = (v: unknown): string => JSON.stringify(v === undefined ? null : v) ?? "null";

/** Ejecuta una herramienta del MCP del panel con la misma validación y auditoría. Devuelve [texto, esError]. */
export const claudeUsarHerramienta = async (
  ctx: TrabajoCtx,
  quien: string,
  nombre: string,
  entrada: unknown,
  permitidas: Set<string>,
): Promise<[string, boolean]> => {
  const { mcp } = ctx.deps;
  if (nombre === "delegar_subagente" && quien === "orquestador") {
    const agente = esObjetoPlano(entrada) ? String(entrada.agente ?? "") : "";
    const instr = esObjetoPlano(entrada) ? String(entrada.instrucciones ?? "") : "";
    if (!Object.prototype.hasOwnProperty.call(AGENTES, agente) || instr.trim() === "") {
      return ["Argumentos inválidos: agente e instrucciones son obligatorios.", true];
    }
    if (trabajoCercaTope(ctx)) {
      return [
        "No se puede delegar: se usó más del 80 % del presupuesto de esta ejecución. Entregá el resultado final con lo que ya tenés.",
        true,
      ];
    }
    trabajoLog(ctx, "orquestador", `delega en ${agente}`, true);
    try {
      const texto = await claudeSubagente(ctx, agente, mbSub(instr, 0, 20000));
      return [mbSub(texto, 0, 20000), false];
    } catch (e) {
      if (e instanceof TrabajoCancelado || e instanceof TrabajoTope) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      trabajoLog(ctx, agente, `falló: ${msg}`);
      return [`El subagente ${agente} falló: ${mbSub(msg, 0, 500)}`, true];
    }
  }
  if (!Object.prototype.hasOwnProperty.call(mcp, nombre) || !permitidas.has(nombre)) {
    return [`Herramienta no disponible para este agente: ${mbSub(nombre, 0, 60)}`, true];
  }
  // PHP: un objeto JSON vacío llega como array vacío; una lista no vacía no es un objeto.
  const args = Array.isArray(entrada) && entrada.length === 0 ? {} : entrada;
  if (!esObjetoPlano(args)) return ["Los argumentos tienen que ser un objeto.", true];
  const { esquema, fn } = mcp[nombre];
  const [limpios, errores] = validar(JSON.parse(JSON.stringify(args)), esquema);
  if (errores.length) {
    await ctx.deps.auditar(ctx.actor, `agente:${nombre}`, `rechazado: ${errores.join("; ")}`);
    return [`Argumentos inválidos: ${errores.join("; ")}`, true];
  }
  try {
    const datos = await fn(limpios, { agente: `panel:${quien}`, actor: ctx.actor });
    await ctx.deps.auditar(ctx.actor, `agente:${nombre}`, mbSub(aJson(limpios), 0, 450));
    let texto = aJson(datos);
    if (mbLen(texto) > CLAUDE_MAX_RESULTADO) {
      texto = `${mbSub(texto, 0, CLAUDE_MAX_RESULTADO)} …[resultado recortado: pedí menos filas o un rango más corto]`;
    }
    return [texto, false];
  } catch (e) {
    if (esErrorMostrable(e)) return [mbSub(e.message, 0, 1000), true];
    console.error("[intel-agentes]", e instanceof Error ? `${e.name}: ${e.message}` : e);
    return ["Error interno al ejecutar la herramienta.", true];
  }
};

/**
 * Bucle de un agente: pide, ejecuta herramientas y repite hasta que el modelo termina.
 * Devuelve el texto final.
 */
export const claudeBucle = async (
  ctx: TrabajoCtx,
  quien: string,
  sistema: string,
  tools: ToolDef[],
  mensaje: string,
  maxTurnos: number,
): Promise<string> => {
  const permitidas = new Set<string>();
  for (const t of tools) if (t.type === undefined) permitidas.add(t.name);
  const mensajes: Array<{ role: "user" | "assistant"; content: unknown }> = [{ role: "user", content: mensaje }];
  let avisado = false;

  for (let turno = 0; turno < maxTurnos; turno++) {
    const cuerpo: Record<string, unknown> = {
      model: ctx.modelo,
      max_tokens: CLAUDE_MAX_TOKENS,
      system: [{ type: "text", text: sistema }],
      messages: mensajes,
      thinking: { type: "adaptive" },
      output_config: { effort: intelConfig.claudeEsfuerzo() },
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
    };
    if (tools.length) cuerpo.tools = tools;
    const resp = await claudePedir(cuerpo, ctx.deps.dormir);
    claudeContabilizar(ctx, resp);

    const parada = String(resp.stop_reason ?? "");
    if (parada === "refusal") {
      const cat = String(resp.stop_details?.category ?? "sin categoría");
      throw new IntelError(`Claude no aceptó continuar la tarea (${quien}, categoría: ${cat}).`, 502);
    }

    // El contenido del asistente se reenvía sin cambios (incluye bloques de razonamiento).
    const contenido: any[] = Array.isArray(resp.content) ? resp.content : [];
    mensajes.push({ role: "assistant", content: contenido });

    const usos: Array<[string, string, unknown]> = [];
    let texto = "";
    for (const b of contenido) {
      if (b?.type === "tool_use") usos.push([b.id, b.name, b.input ?? {}]);
      else if (b?.type === "text") texto += String(b.text ?? "");
    }
    if (texto.trim() !== "" && usos.length) trabajoLog(ctx, quien, texto);

    if (usos.length) {
      const resultados: Record<string, unknown>[] = [];
      for (const [idUso, nombre, entradaObj] of usos) {
        trabajoLog(ctx, quien, `usa ${nombre}`, true);
        const [salida, esError] = await claudeUsarHerramienta(ctx, quien, String(nombre), entradaObj, permitidas);
        if (esError) trabajoLog(ctx, quien, `${nombre} → error: ${salida}`);
        const r: Record<string, unknown> = { type: "tool_result", tool_use_id: idUso, content: salida };
        if (esError) r.is_error = true;
        resultados.push(r);
      }
      // Cerca del tope: pedir que cierre con lo que tiene en vez de cortarse sin resultado.
      if (!avisado && trabajoCercaTope(ctx)) {
        avisado = true;
        resultados.push({
          type: "text",
          text: "Aviso del sistema: se usó más del 80 % del presupuesto de esta ejecución. No uses más herramientas salvo una imprescindible: entregá ya tu resultado final con lo que tenés e indicá qué quedó sin revisar.",
        });
        trabajoLog(ctx, quien, "cerca del tope de costo: se le pide cerrar", true);
      }
      mensajes.push({ role: "user", content: resultados });
      await trabajoGuardarAvance(ctx);
      continue;
    }

    await trabajoGuardarAvance(ctx);
    if (parada === "pause_turn") continue; // una herramienta del servidor (búsqueda web) pidió seguir
    if (parada === "max_tokens") {
      mensajes.push({ role: "user", content: "Tu respuesta se cortó por longitud. Continuá desde donde quedaste, más conciso." });
      continue;
    }
    return texto;
  }
  throw new TrabajoTope(`El agente ${quien} llegó al máximo de pasos sin terminar.`);
};

export const claudeReglas = (ctx: TrabajoCtx): string => ctx.deps.leerMd("CLAUDE.md")[1];

export const claudeSubagente = async (ctx: TrabajoCtx, agente: string, instrucciones: string): Promise<string> => {
  const [meta, cuerpo] = ctx.deps.leerMd(`agents/${agente}.md`);
  const sistema = `${claudeReglas(ctx)}\n\n---\n\n# Tu rol\n\n${cuerpo}${claudeEntorno(false, ctx.deps.ahora())}`;
  const tools = claudeHerramientas(String(meta.tools ?? ""), ctx.deps.mcp, false);
  const texto = await claudeBucle(ctx, agente, sistema, tools, instrucciones, CLAUDE_TURNOS_SUB);
  trabajoLog(ctx, agente, "terminó", true);
  return texto;
};

export const trabajoNuevoCtx = (trabajo: TrabajoFila, deps: AgentesDeps): TrabajoCtx => ({
  id: Number(trabajo.id),
  tarea: trabajo.tarea,
  modelo: trabajo.modelo || intelConfig.claudeModelo(),
  tope: intelConfig.agentesTopeUsd(),
  llamadas: 0,
  tokens_entrada: 0,
  tokens_salida: 0,
  tokens_cache: 0,
  costo: 0,
  registro: [],
  progreso: "iniciando",
  actor: { id: null, usuario: `agentes:${trabajo.tarea}` },
  deps,
});

/** Ejecuta un trabajo ya marcado EN_CURSO. Nunca lanza por errores del agente: quedan en el trabajo. */
export const trabajoEjecutar = async (trabajo: TrabajoFila, deps: AgentesDeps): Promise<TrabajoCtx> => {
  const ctx = trabajoNuevoCtx(trabajo, deps);
  const inicio = deps.ahora();

  try {
    const [meta, cuerpoMd] = deps.leerMd(`commands/${trabajo.tarea}.md`);
    const arg = trabajo.argumento ?? "";
    const cuerpo = cuerpoMd.split("$ARGUMENTS").join(arg);
    const sistema = claudeReglas(ctx) + claudeEntorno(true, deps.ahora());
    const tools = claudeHerramientas(String(meta["allowed-tools"] ?? ""), deps.mcp, true);
    trabajoLog(ctx, "orquestador", `inicia ${trabajo.tarea}${arg !== "" ? ` (${arg})` : ""}`, true);

    const final = await claudeBucle(ctx, "orquestador", sistema, tools, cuerpo, CLAUDE_TURNOS_ORQ);

    trabajoLog(ctx, "orquestador", "terminó", true);
    await deps.db.finalizarOk(ctx, final);
    await deps.auditar(ctx.actor, "agentes_ok", `${trabajo.tarea} #${ctx.id} · US$ ${ctx.costo.toFixed(2)}`);
  } catch (e) {
    const cancelado = e instanceof TrabajoCancelado;
    const mostrable = esErrorMostrable(e);
    const mensaje = mostrable ? (e as Error).message : `Error interno: ${e instanceof Error ? e.name : typeof e}`;
    if (!mostrable) {
      console.error("[intel-agentes]", e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ""}` : e);
    }
    trabajoLog(ctx, "sistema", mensaje, true);
    try {
      await deps.db.finalizarError(ctx, cancelado ? "CANCELADO" : "ERROR", mbSub(mensaje, 0, 1000));
    } catch (e2) {
      console.error("[intel-agentes] no se pudo guardar el error del trabajo", ctx.id, e2 instanceof Error ? e2.message : e2);
    }
    await deps.auditar(ctx.actor, "agentes_error", `${trabajo.tarea} #${ctx.id}: ${mbSub(mensaje, 0, 300)}`);
  }

  // Ninguna ejecución de agente queda abierta si el trabajo se cortó.
  try {
    await deps.db.cerrarEjecuciones(inicio);
  } catch (e) {
    console.error("[intel-agentes] no se pudieron cerrar las ejecuciones abiertas:", e instanceof Error ? e.message : e);
  }
  return ctx;
};

/** Dependencias reales (el worker les agrega `mcp` = mcpHerramientas()). */
export const agentesDepsReales = (mcp: HerramientasMcp): AgentesDeps => ({
  db: agentesDbReal,
  mcp,
  auditar,
  dormir: dormirReal,
  leerMd: (relativo) => mdLeer(relativo),
  ahora: () => new Date(),
});
