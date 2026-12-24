import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { AGENTES, ESQ_EJECUCION_INICIO } from "../../core/estados.js";
import { http_, type HttpOpciones, type HttpResultado } from "../http.js";
import {
  CLAUDE_BETA,
  CLAUDE_MAX_RESULTADO,
  CLAUDE_VERSION_API,
  claudeContabilizar,
  claudeHerramientas,
  claudePedir,
  trabajoEjecutar,
  trabajoLog,
  trabajoNuevoCtx,
  type AgentesDeps,
  type HerramientasMcp,
  type TrabajoCtx,
} from "./claude.js";

/* ---------- Dobles ---------- */

const CLAVE = `sk-ant-${"a".repeat(30)}`;
const ENV_ANTES = { ...process.env };

beforeEach(() => {
  process.env.INTEL_CLAUDE_API_KEY = CLAVE;
  process.env.INTEL_CLAUDE_MODELO = "claude-opus-5-5";
  process.env.INTEL_CLAUDE_ESFUERZO = "high";
  process.env.INTEL_AGENTES_TOPE_USD = "1";
  delete process.env.INTEL_CLAUDE_URL;
});
afterEach(() => {
  http_.usar(null);
  process.env = { ...ENV_ANTES };
});

type Pedido = { url: string; o: HttpOpciones; cuerpo: any };

/** Cliente HTTP falso: responde en orden y guarda los pedidos. */
const fakeHttp = (respuestas: Array<Partial<HttpResultado> & { json?: unknown }>) => {
  const pedidos: Pedido[] = [];
  http_.usar(async (url, o = {}) => {
    pedidos.push({ url, o, cuerpo: JSON.parse(String(o.body)) });
    const r = respuestas.shift();
    if (!r) throw new Error("sin más respuestas falsas");
    return {
      status: r.status ?? 200,
      headers: r.headers ?? {},
      body: r.json !== undefined ? JSON.stringify(r.json) : r.body ?? "",
      cortado: false,
      error: r.error ?? null,
      ms: 1,
    };
  });
  return pedidos;
};

const uso = (ent = 1000, sal = 100) => ({ input_tokens: ent, output_tokens: sal, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 });
const resp = (content: unknown[], stop_reason = "end_turn", usage = uso(), extra: Record<string, unknown> = {}) => ({
  json: { id: "msg", type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason, usage, ...extra },
});
const texto = (t: string) => ({ type: "text", text: t });
const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });

const MD: Record<string, [Record<string, string>, string]> = {
  "CLAUDE.md": [{}, "REGLAS"],
  "commands/analisis-diario.md": [{ "allowed-tools": "Agent, Task, WebFetch, WebSearch, *" }, "Analizá $ARGUMENTS y otra vez $ARGUMENTS"],
  "commands/informe-mejora.md": [{ "allowed-tools": "Agent, Task, *" }, "Ciclo mensual"],
  "agents/inspector.md": [{ tools: "agents_run_start, leer_algo" }, "ROL INSPECTOR"],
};

const crearDeps = (opc: { estado?: () => string; mcp?: HerramientasMcp } = {}) => {
  const auditoria: Array<[string, string]> = [];
  const esperas: number[] = [];
  const fin: { ok?: string; error?: [string, string]; cerradas?: Date } = {};
  const avances: TrabajoCtx[] = [];
  const llamadasFn: Array<{ nombre: string; args: any; ctx: any }> = [];
  const mcp: HerramientasMcp = opc.mcp ?? {
    agents_run_start: {
      descripcion: "Inicia ejecución",
      esquema: ESQ_EJECUCION_INICIO as any,
      escribe: true,
      fn: (args, ctx) => {
        llamadasFn.push({ nombre: "agents_run_start", args, ctx });
        return { id: 7 };
      },
    },
    leer_algo: {
      descripcion: "Lee algo",
      esquema: { type: "object", properties: { n: { type: "integer", minimum: 1 } }, required: ["n"], additionalProperties: false },
      escribe: false,
      fn: (args, ctx) => {
        llamadasFn.push({ nombre: "leer_algo", args, ctx });
        return { filas: "x".repeat(Number(args.n)) };
      },
    },
    secreta: {
      descripcion: "No permitida al inspector",
      esquema: { type: "object", properties: {} },
      escribe: true,
      fn: () => ({ ok: true }),
    },
  };
  const deps: AgentesDeps = {
    db: {
      guardarAvance: async (ctx) => {
        avances.push(JSON.parse(JSON.stringify({ ...ctx, deps: undefined })));
        return opc.estado ? opc.estado() : "EN_CURSO";
      },
      finalizarOk: async (_ctx, r) => {
        fin.ok = r;
      },
      finalizarError: async (_ctx, estado, m) => {
        fin.error = [estado, m];
      },
      cerrarEjecuciones: async (d) => {
        fin.cerradas = d;
      },
    },
    mcp,
    auditar: async (_a, accion, detalle = "") => {
      auditoria.push([accion, detalle]);
    },
    dormir: async (s) => {
      esperas.push(s);
    },
    leerMd: (rel) => {
      const md = MD[rel];
      if (!md) throw new Error(`falta ${rel}`);
      return md;
    },
    ahora: () => new Date("2026-12-24T15:00:00Z"),
  };
  return { deps, auditoria, esperas, fin, avances, llamadasFn };
};

const TRABAJO = { id: 5, tarea: "analisis-diario", argumento: "2026-12-23", modelo: "claude-opus-5-5" };

/* ---------- Pedido ---------- */

test("pedido: cuerpo, headers y herramientas iguales al PHP", async () => {
  const pedidos = fakeHttp([resp([{ type: "thinking", thinking: "…", signature: "SIG" }, texto("## Resultado")])]);
  const { deps, fin } = crearDeps();
  const ctx = await trabajoEjecutar(TRABAJO, deps);

  assert.equal(fin.ok, "## Resultado");
  assert.equal(fin.error, undefined);
  assert.equal(pedidos.length, 1);
  const { url, o, cuerpo } = pedidos[0];
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(o.method, "POST");
  assert.equal(o.timeoutMs, 600_000);
  assert.deepEqual(o.headers, {
    "Content-Type": "application/json",
    "x-api-key": CLAVE,
    "anthropic-version": CLAUDE_VERSION_API,
    "anthropic-beta": CLAUDE_BETA,
  });
  assert.equal(CLAUDE_VERSION_API, "2026-10-21");
  assert.equal(CLAUDE_BETA, "server-side-fallback-2026-07-01");
  assert.deepEqual(Object.keys(cuerpo), [
    "model", "max_tokens", "system", "messages", "thinking", "output_config", "fallbacks", "cache_control", "tools",
  ]);
  assert.equal(cuerpo.model, "claude-opus-5-5");
  assert.equal(cuerpo.max_tokens, 16000);
  assert.deepEqual(cuerpo.thinking, { type: "adaptive" });
  assert.deepEqual(cuerpo.output_config, { effort: "high" });
  assert.equal(cuerpo.fallbacks, "default");
  assert.deepEqual(cuerpo.cache_control, { type: "ephemeral" });
  assert.equal(cuerpo.system.length, 1);
  assert.equal(cuerpo.system[0].type, "text");
  assert.ok(cuerpo.system[0].text.startsWith("REGLAS\n\n## Entorno de ejecución"));
  assert.ok(cuerpo.system[0].text.includes("Hoy es 2026-12-24 (America/Argentina/Buenos_Aires)"));
  assert.ok(cuerpo.system[0].text.includes("delegar_subagente"));
  // $ARGUMENTS reemplazado en todas sus apariciones
  assert.deepEqual(cuerpo.messages, [{ role: "user", content: "Analizá 2026-12-23 y otra vez 2026-12-23" }]);
  const nombres = cuerpo.tools.map((t: any) => t.name);
  assert.deepEqual(nombres, ["agents_run_start", "leer_algo", "secreta", "delegar_subagente", "web_search", "web_fetch"]);
  assert.deepEqual(cuerpo.tools[4], { type: "web_search_20260209", name: "web_search", max_uses: 8 });
  assert.deepEqual(cuerpo.tools[5], { type: "web_fetch_20260209", name: "web_fetch", max_uses: 8, max_content_tokens: 20000 });
  assert.deepEqual(cuerpo.tools[3].input_schema.properties.agente.enum, Object.keys(AGENTES));
  assert.deepEqual(cuerpo.tools[2].input_schema, { type: "object", properties: {} });
  // contabilidad: 1000 entrada * 4 + 100 salida * 20 por millón
  assert.equal(ctx.llamadas, 1);
  assert.ok(Math.abs(ctx.costo - 0.006) < 1e-12);
  assert.ok(ctx.registro[0].startsWith("[12:00:00] orquestador: inicia analisis-diario (2026-12-23)"));
  assert.equal(ctx.progreso, "orquestador: terminó");
  assert.ok(fin.cerradas instanceof Date);
});

test("herramientas: sin web ni delegación para subagentes; esquema sin properties recibe {}", () => {
  const { deps } = crearDeps();
  const t = claudeHerramientas("mcp__underc0de-intel__leer_algo, WebSearch, inexistente, 0", deps.mcp, false);
  assert.deepEqual(t.map((x) => x.name), ["leer_algo", "web_search"]);
  const sinProps = claudeHerramientas("x", { x: { descripcion: "d", esquema: { type: "object" } as any, escribe: false, fn: () => 1 } }, false);
  assert.deepEqual(sinProps[0].input_schema, { type: "object", properties: {} });
});

/* ---------- Reintentos ---------- */

test("reintentos: 529 y 429 con retry-after, después 200", async () => {
  fakeHttp([
    { status: 529, json: { error: { message: "overloaded" } } },
    { status: 429, headers: { "retry-after": "3" }, json: { error: { message: "rate" } } },
    { status: 0, error: "ECONNRESET" },
    { status: 429, headers: { "retry-after": "999" } },
    resp([texto("ok")]),
  ]);
  const esperas: number[] = [];
  const r = await claudePedir({ a: 1 }, async (s) => void esperas.push(s));
  assert.equal(r.content[0].text, "ok");
  assert.deepEqual(esperas, [5, 3, 20, 120]);
});

test("reintentos: 401/403/404 no se reintentan y dan un mensaje claro", async () => {
  for (const [status, msg] of [
    [401, "la API key de Claude no es válida (HTTP 401: invalid x-api-key)"],
    [403, "la API key de Claude no tiene permiso para este modelo (HTTP 403: invalid x-api-key)"],
    [404, "el modelo configurado no existe (HTTP 404: invalid x-api-key)"],
    [400, "la API de Claude rechazó el pedido (HTTP 400: invalid x-api-key)"],
  ] as const) {
    fakeHttp([{ status, json: { error: { message: "invalid x-api-key" } } }]);
    const esperas: number[] = [];
    await assert.rejects(claudePedir({}, async (s) => void esperas.push(s)), (e: any) => {
      assert.equal(e.message, msg);
      assert.ok(!e.message.includes(CLAVE));
      return true;
    });
    assert.deepEqual(esperas, []);
  }
});

test("reintentos: 5 intentos como máximo, backoff exponencial con tope de 120 s", async () => {
  const pedidos = fakeHttp(Array.from({ length: 5 }, () => ({ status: 503, body: "<html>" })));
  const esperas: number[] = [];
  await assert.rejects(claudePedir({}, async (s) => void esperas.push(s)), /no respondió después de varios intentos: HTTP 503$/);
  assert.equal(pedidos.length, 5);
  assert.deepEqual(esperas, [5, 10, 20, 40]);
});

/* ---------- Contabilidad ---------- */

test("contabilidad: precios por modelo, caché, búsquedas web y modelo desconocido", () => {
  const { deps } = crearDeps();
  const ctx = trabajoNuevoCtx({ ...TRABAJO, modelo: "claude-sonnet-5-5" }, deps);
  claudeContabilizar(ctx, {
    model: "claude-haiku-5-5",
    usage: { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, server_tool_use: { web_search_requests: 3 } },
  });
  assert.ok(Math.abs(ctx.costo - (0.1 + 0.5 + 0.125 + 0.01 + 0.03)) < 1e-9);
  assert.equal(ctx.tokens_entrada, 3_000_000);
  assert.equal(ctx.tokens_salida, 1_000_000);
  assert.equal(ctx.tokens_cache, 1_000_000);
  // modelo de la respuesta desconocido → el del trabajo (sonnet)
  claudeContabilizar(ctx, { model: "otro", usage: { input_tokens: 1_000_000 } });
  assert.ok(Math.abs(ctx.costo - (0.765 + 2)) < 1e-9);
  assert.equal(ctx.llamadas, 2);
  // ni el de la respuesta ni el del trabajo → opus
  const ctx2 = trabajoNuevoCtx({ ...TRABAJO, modelo: "raro" }, deps);
  claudeContabilizar(ctx2, { usage: { output_tokens: 1_000_000 } });
  assert.equal(ctx2.costo, 20);
});

test("registro: máximo 400 líneas, espacios colapsados y progreso de 250 caracteres", () => {
  const { deps } = crearDeps();
  const ctx = trabajoNuevoCtx(TRABAJO, deps);
  for (let i = 0; i < 405; i++) trabajoLog(ctx, "x", `línea\n  ${i}`);
  assert.equal(ctx.registro.length, 400);
  assert.equal(ctx.registro[0], "[12:00:00] x: línea 5");
  trabajoLog(ctx, "quien", "y".repeat(500), true);
  assert.equal(ctx.progreso.length, 250);
  assert.equal(ctx.registro[399].length, "[12:00:00] quien: ".length + 400);
});

/* ---------- Topes ---------- */

const usoCaro = (usd: number) => uso(0, Math.round((usd * 1e6) / 20));

test("tope por ejecución: corta con ERROR al pasar INTEL_AGENTES_TOPE_USD", async () => {
  fakeHttp([resp([toolUse("t1", "leer_algo", { n: 1 })], "tool_use", usoCaro(1.2))]);
  const { deps, fin, auditoria } = crearDeps();
  const ctx = await trabajoEjecutar(TRABAJO, deps);
  assert.deepEqual(fin.error, ["ERROR", "Se alcanzó el tope de costo por ejecución (US$ 1.00)."]);
  assert.equal(fin.ok, undefined);
  assert.ok(auditoria.some(([a, d]) => a === "agentes_error" && d === "analisis-diario #5: Se alcanzó el tope de costo por ejecución (US$ 1.00)."));
  assert.equal(ctx.progreso, "sistema: Se alcanzó el tope de costo por ejecución (US$ 1.00).");
});

test("aviso del 80 %: se agrega una vez a los resultados y bloquea delegar", async () => {
  const pedidos = fakeHttp([
    resp([toolUse("t1", "leer_algo", { n: 1 })], "tool_use", usoCaro(0.85)),
    resp([toolUse("t2", "delegar_subagente", { agente: "inspector", instrucciones: "x" }), toolUse("t3", "leer_algo", { n: 1 })], "tool_use", uso(0, 0)),
    resp([texto("final")], "end_turn", uso(0, 0)),
  ]);
  const { deps, fin } = crearDeps();
  await trabajoEjecutar(TRABAJO, deps);
  assert.equal(fin.ok, "final");
  const ult1 = pedidos[1].cuerpo.messages.at(-1);
  assert.equal(ult1.role, "user");
  assert.equal(ult1.content.length, 2);
  assert.equal(ult1.content[1].type, "text");
  assert.ok(ult1.content[1].text.startsWith("Aviso del sistema: se usó más del 80 %"));
  const ult2 = pedidos[2].cuerpo.messages.at(-1);
  assert.equal(ult2.content.length, 2); // sin un segundo aviso
  assert.equal(ult2.content[0].is_error, true);
  assert.ok(ult2.content[0].content.startsWith("No se puede delegar: se usó más del 80 %"));
});

test("máximo de turnos del orquestador → ERROR", async () => {
  fakeHttp(Array.from({ length: 40 }, () => resp([], "pause_turn", uso(0, 0))));
  const { deps, fin } = crearDeps();
  const ctx = await trabajoEjecutar(TRABAJO, deps);
  assert.equal(ctx.llamadas, 40);
  assert.deepEqual(fin.error, ["ERROR", "El agente orquestador llegó al máximo de pasos sin terminar."]);
});

/* ---------- Paradas ---------- */

test("refusal: el trabajo termina con error y la categoría", async () => {
  fakeHttp([resp([], "refusal", uso(), { stop_details: { category: "cyber" } })]);
  const { deps, fin } = crearDeps();
  await trabajoEjecutar(TRABAJO, deps);
  assert.deepEqual(fin.error, ["ERROR", "Claude no aceptó continuar la tarea (orquestador, categoría: cyber)."]);
});

test("pause_turn: sigue con el contenido del asistente reenviado sin cambios (razonamiento y firmas)", async () => {
  const bloques = [
    { type: "thinking", thinking: "pienso", signature: "Zm9v==" },
    { type: "server_tool_use", id: "srv1", name: "web_search", input: { query: "q" } },
    { type: "web_search_tool_result", tool_use_id: "srv1", content: [{ type: "web_search_result", url: "https://x", encrypted_content: "E" }] },
    { type: "redacted_thinking", data: "R" },
  ];
  const pedidos = fakeHttp([resp(bloques, "pause_turn"), resp([texto("listo")])]);
  const { deps, fin } = crearDeps();
  await trabajoEjecutar(TRABAJO, deps);
  assert.equal(fin.ok, "listo");
  assert.deepEqual(pedidos[1].cuerpo.messages[1], { role: "assistant", content: bloques });
  assert.equal(pedidos[1].cuerpo.messages.length, 2);
});

test("max_tokens: pide continuar más conciso", async () => {
  const pedidos = fakeHttp([resp([texto("parcial")], "max_tokens"), resp([texto("completo")])]);
  const { deps, fin } = crearDeps();
  await trabajoEjecutar(TRABAJO, deps);
  assert.equal(fin.ok, "completo");
  assert.deepEqual(pedidos[1].cuerpo.messages.at(-1), {
    role: "user",
    content: "Tu respuesta se cortó por longitud. Continuá desde donde quedaste, más conciso.",
  });
});

test("cancelación: si el trabajo pasó a CANCELANDO se corta con CANCELADO", async () => {
  fakeHttp([resp([toolUse("t1", "leer_algo", { n: 1 })], "tool_use")]);
  const { deps, fin } = crearDeps({ estado: () => "CANCELANDO" });
  await trabajoEjecutar(TRABAJO, deps);
  assert.deepEqual(fin.error, ["CANCELADO", "Cancelado por un admin."]);
});

/* ---------- Delegación ---------- */

test("delegación: el subagente corre con su rol y sus herramientas, y su resumen vuelve al orquestador", async () => {
  const pedidos = fakeHttp([
    resp([texto("Delego."), toolUse("o1", "delegar_subagente", { agente: "inspector", instrucciones: "Revisá diciembre" })], "tool_use"),
    resp([toolUse("s1", "secreta", {}), toolUse("s2", "leer_algo", { n: 3 })], "tool_use"),
    resp([texto("RESUMEN DEL INSPECTOR")]),
    resp([texto("Informe final")]),
  ]);
  const { deps, fin, llamadasFn, auditoria } = crearDeps();
  const ctx = await trabajoEjecutar(TRABAJO, deps);
  assert.equal(fin.ok, "Informe final");
  assert.equal(ctx.llamadas, 4);

  const sub = pedidos[1].cuerpo;
  assert.ok(sub.system[0].text.startsWith("REGLAS\n\n---\n\n# Tu rol\n\nROL INSPECTOR\n\n## Entorno de ejecución"));
  assert.ok(sub.system[0].text.includes("Contrato de salida"));
  assert.deepEqual(sub.messages[0], { role: "user", content: "Revisá diciembre" });
  assert.deepEqual(sub.tools.map((t: any) => t.name), ["agents_run_start", "leer_algo"]);

  const resultadosSub = pedidos[2].cuerpo.messages.at(-1).content;
  assert.deepEqual(resultadosSub[0], {
    type: "tool_result",
    tool_use_id: "s1",
    content: "Herramienta no disponible para este agente: secreta",
    is_error: true,
  });
  assert.deepEqual(resultadosSub[1], { type: "tool_result", tool_use_id: "s2", content: '{"filas":"xxx"}' });
  assert.deepEqual(llamadasFn[0].ctx, { agente: "panel:inspector", actor: { id: null, usuario: "agentes:analisis-diario" } });
  assert.ok(auditoria.some(([a, d]) => a === "agente:leer_algo" && d === '{"n":3}'));

  const vuelta = pedidos[3].cuerpo.messages.at(-1).content;
  assert.deepEqual(vuelta, [{ type: "tool_result", tool_use_id: "o1", content: "RESUMEN DEL INSPECTOR" }]);
  assert.ok(ctx.registro.some((l) => l.endsWith("orquestador: Delego.")));
  assert.ok(ctx.registro.some((l) => l.endsWith("orquestador: delega en inspector")));
  assert.ok(ctx.registro.some((l) => l.endsWith("inspector: terminó")));
});

test("delegación: agente inválido o sin instrucciones, y subagente que falla", async () => {
  const pedidos = fakeHttp([
    resp([toolUse("o1", "delegar_subagente", { agente: "nadie", instrucciones: "x" }), toolUse("o2", "delegar_subagente", { agente: "inspector", instrucciones: "  " })], "tool_use"),
    resp([toolUse("o3", "delegar_subagente", { agente: "inspector", instrucciones: "y" })], "tool_use"),
    { status: 400, json: { error: { message: "mal" } } },
    resp([texto("fin")]),
  ]);
  const { deps, fin } = crearDeps();
  await trabajoEjecutar(TRABAJO, deps);
  assert.equal(fin.ok, "fin");
  const r1 = pedidos[1].cuerpo.messages.at(-1).content;
  assert.equal(r1[0].content, "Argumentos inválidos: agente e instrucciones son obligatorios.");
  assert.equal(r1[1].content, "Argumentos inválidos: agente e instrucciones son obligatorios.");
  const r3 = pedidos[3].cuerpo.messages.at(-1).content;
  assert.equal(r3[0].is_error, true);
  assert.equal(r3[0].content, "El subagente inspector falló: la API de Claude rechazó el pedido (HTTP 400: mal)");
});

/* ---------- Herramientas: validación ---------- */

test("herramientas: validación, auditoría de rechazos, errores mostrables/internos y recorte a 40000", async () => {
  const mcp: HerramientasMcp = {
    leer_algo: {
      descripcion: "d",
      esquema: { type: "object", properties: { n: { type: "integer", minimum: 1 } }, required: ["n"], additionalProperties: false },
      escribe: false,
      fn: (a) => ({ s: "é".repeat(a.n) }),
    },
    falla_visible: {
      descripcion: "d",
      esquema: { type: "object", properties: {} },
      escribe: false,
      fn: async () => {
        const { IntelError } = await import("../../core/errores.js");
        throw new IntelError("No existe la recomendación.");
      },
    },
    falla_interna: {
      descripcion: "d",
      esquema: { type: "object", properties: {} },
      escribe: false,
      fn: () => {
        throw new TypeError("x is undefined");
      },
    },
  };
  const pedidos = fakeHttp([
    resp(
      [
        toolUse("a", "leer_algo", { n: 0, extra: 1 }),
        toolUse("b", "leer_algo", [1, 2]),
        toolUse("c", "falla_visible", []),
        toolUse("d", "falla_interna", {}),
        toolUse("e", "leer_algo", { n: 50000 }),
      ],
      "tool_use",
    ),
    resp([texto("ok")]),
  ]);
  const { deps, auditoria } = crearDeps({ mcp });
  const errOriginal = console.error;
  console.error = () => undefined;
  try {
    await trabajoEjecutar({ ...TRABAJO, tarea: "informe-mejora", argumento: "" }, deps);
  } finally {
    console.error = errOriginal;
  }
  const r = pedidos[1].cuerpo.messages.at(-1).content;
  assert.equal(r[0].is_error, true);
  assert.ok(r[0].content.startsWith("Argumentos inválidos: Campo no permitido: extra"));
  assert.ok(auditoria.some(([a, d]) => a === "agente:leer_algo" && d.startsWith("rechazado: Campo no permitido: extra")));
  assert.equal(r[1].content, "Los argumentos tienen que ser un objeto.");
  assert.equal(r[2].content, "No existe la recomendación.");
  assert.equal(r[3].content, "Error interno al ejecutar la herramienta.");
  assert.equal(r[4].is_error, undefined);
  assert.ok(r[4].content.endsWith(" …[resultado recortado: pedí menos filas o un rango más corto]"));
  assert.equal(Array.from(r[4].content as string).length, CLAUDE_MAX_RESULTADO + " …[resultado recortado: pedí menos filas o un rango más corto]".length);
});

test("error interno del ejecutor: mensaje genérico y no se lanza hacia afuera", async () => {
  fakeHttp([]);
  const { deps, fin } = crearDeps();
  deps.leerMd = () => {
    throw new TypeError("boom");
  };
  const errOriginal = console.error;
  console.error = () => undefined;
  try {
    await trabajoEjecutar(TRABAJO, deps);
  } finally {
    console.error = errOriginal;
  }
  assert.deepEqual(fin.error, ["ERROR", "Error interno: TypeError"]);
  assert.ok(fin.cerradas);
});
