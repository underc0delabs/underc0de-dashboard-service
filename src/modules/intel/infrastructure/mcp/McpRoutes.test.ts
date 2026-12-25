import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import ConfigureServerMiddlewares from "../../../../server/MiddlewaresConfig.js";
import { IntelError } from "../../core/errores.js";
import type { IntelActor } from "../auditoria.js";
import type { Herramientas } from "./herramientas.js";
import { buildMcpRouter, type McpDeps } from "./McpRoutes.js";
import { hashToken, type TokenFila } from "./tokens.js";

/**
 * Servidor MCP con el router real y los middlewares globales reales (parser JSON, CORS), sin base
 * ni red: tokens, auditoría, límite y herramientas son falsos.
 */
const TOK_LECTURA = `u0i_${"a".repeat(48)}`;
const TOK_ESCRITURA = `u0i_${"b".repeat(48)}`;
const TOK_ADMIN_INACTIVO = `u0i_${"c".repeat(48)}`;
const TOK_ADMIN_EDITOR = `u0i_${"d".repeat(48)}`;
const TOK_ADMIN_BORRADO = `u0i_${"e".repeat(48)}`;
const TOK_IMPORTADO = `u0i_${"f".repeat(48)}`;

const fila = (id: number, nombre: string, escritura: boolean, admin: Partial<TokenFila> = {}): TokenFila => ({
  id,
  nombre,
  prefijo: "u0i_xxxxxxxx",
  permite_escritura: escritura,
  creado_por: "admin",
  creado_por_admin_id: 7,
  creado_en: new Date(),
  ultimo_uso: null,
  revocado_en: null,
  admin_id: 7,
  admin_status: true,
  admin_rol: "Admin",
  ...admin,
});

const TOKENS = new Map<string, TokenFila>([
  [hashToken(TOK_LECTURA), fila(1, "lector", false)],
  [hashToken(TOK_ESCRITURA), fila(2, "escritor", true, { admin_rol: "GestionAdmin" })],
  [hashToken(TOK_ADMIN_INACTIVO), fila(3, "inactivo", true, { admin_status: false })],
  [hashToken(TOK_ADMIN_EDITOR), fila(4, "editor", true, { admin_rol: "Editor" })],
  [hashToken(TOK_ADMIN_BORRADO), fila(5, "huerfano", true, { admin_id: null, admin_status: null, admin_rol: null })],
  [hashToken(TOK_IMPORTADO), fila(6, "viejo", true, { creado_por_admin_id: null, admin_id: null, admin_status: null, admin_rol: null })],
]);

const herramientasFalsas = (llamadas: Array<[string, unknown, string]>): Herramientas => ({
  leer: {
    descripcion: "Lee algo.",
    esquema: { type: "object", properties: { n: { type: "integer", minimum: 1 } }, required: [], additionalProperties: false },
    escribe: false,
    permisos: ["intel-temas"],
    fn: async (a, ctx) => {
      llamadas.push(["leer", a, ctx.agente]);
      return { valor: a.n ?? 0, ruta: "a/b", _aviso: "x" };
    },
  },
  escribir: {
    descripcion: "Escribe algo.",
    esquema: { type: "object", properties: { texto: { type: "string", minLength: 3 } }, required: ["texto"], additionalProperties: false },
    escribe: true,
    permisos: ["intel-estudio"],
    fn: async (a, ctx) => {
      llamadas.push(["escribir", a, ctx.actor.usuario]);
      return { ok: true };
    },
  },
  falla: {
    descripcion: "Falla con un mensaje para el cliente.",
    esquema: { type: "object", properties: {}, required: [], additionalProperties: false },
    escribe: false,
    permisos: ["intel-informes"],
    fn: async () => {
      throw new IntelError("El informe no existe.");
    },
  },
  rompe: {
    descripcion: "Error interno.",
    esquema: { type: "object", properties: {}, required: [], additionalProperties: false },
    escribe: false,
    permisos: ["intel-informes"],
    fn: async () => {
      throw new Error("ECONNREFUSED 10.0.0.1:5432 /root/secreto");
    },
  },
});

const iniciar = async (opts: { habilitado?: boolean; llamadasMinuto?: number } = {}) => {
  const auditoria: Array<[string, string, string]> = [];
  const llamadas: Array<[string, unknown, string]> = [];
  const usos: number[] = [];
  let demoras = 0;
  const deps: McpDeps = {
    habilitado: () => opts.habilitado ?? true,
    buscarToken: async (h) => TOKENS.get(h) ?? null,
    marcarUso: async (id) => usos.push(id),
    llamadasUltimoMinuto: async () => opts.llamadasMinuto ?? 0,
    auditar: async (actor: IntelActor, accion: string, detalle = "") => {
      auditoria.push([actor.usuario, accion, detalle]);
    },
    herramientas: () => herramientasFalsas(llamadas),
    demoraInvalido: async () => {
      demoras++;
    },
  };
  const app = express();
  ConfigureServerMiddlewares(app);
  app.use("/api/v1", buildMcpRouter(deps));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/gestion/intel/mcp`;
  const pedir = async (cuerpo: unknown, headers: Record<string, string> = { "X-Intel-Token": TOK_ESCRITURA }, method = "POST") => {
    const r = await fetch(base, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: method === "POST" ? (typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo)) : undefined,
    });
    const texto = await r.text();
    return { status: r.status, headers: r.headers, texto, json: texto ? JSON.parse(texto) : null };
  };
  return { pedir, auditoria, llamadas, usos, demoras: () => demoras, cerrar: () => new Promise((r) => server.close(r)) };
};

const rpc = (method: string, params?: unknown, id: unknown = 1) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });

test("initialize: versión soportada o la de por defecto; ping; sin code/ref agregados", async () => {
  const s = await iniciar();
  try {
    let r = await s.pedir(rpc("initialize", { protocolVersion: "2025-03-26" }));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.match(String(r.headers.get("content-type")), /application\/json/);
    assert.equal(r.json.result.protocolVersion, "2025-03-26");
    assert.equal(r.json.result.serverInfo.name, "underc0de-intelligence");
    assert.deepEqual(r.json.result.capabilities, { tools: { listChanged: false } });
    r = await s.pedir(rpc("initialize", { protocolVersion: "1999-01-01" }));
    assert.equal(r.json.result.protocolVersion, "2025-06-18");
    r = await s.pedir(rpc("ping", undefined, "x"));
    assert.deepEqual(r.json, { jsonrpc: "2.0", id: "x", result: {} });
    assert.deepEqual(s.usos, [2, 2, 2]);
  } finally {
    await s.cerrar();
  }
});

test("tools/list: un token de solo lectura no ve las herramientas que escriben", async () => {
  const s = await iniciar();
  try {
    const lect = await s.pedir(rpc("tools/list"), { Authorization: `Bearer ${TOK_LECTURA}` });
    const nombres = lect.json.result.tools.map((t: any) => t.name);
    assert.deepEqual(nombres, ["leer", "falla", "rompe"]);
    const leer = lect.json.result.tools[0];
    assert.deepEqual(leer.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.equal(leer.inputSchema.type, "object");
    const esc = await s.pedir(rpc("tools/list"));
    assert.ok(esc.json.result.tools.some((t: any) => t.name === "escribir" && t.annotations.readOnlyHint === false));
  } finally {
    await s.cerrar();
  }
});

test("tools/call: éxito, auditoría con los argumentos y structuredContent", async () => {
  const s = await iniciar();
  try {
    const r = await s.pedir(rpc("tools/call", { name: "leer", arguments: { n: "5" } }));
    assert.equal(r.json.result.isError, false);
    assert.deepEqual(r.json.result.structuredContent, { valor: 5, ruta: "a/b", _aviso: "x" });
    assert.equal(r.json.result.content[0].text, '{"valor":5,"ruta":"a/b","_aviso":"x"}');
    assert.deepEqual(s.llamadas[0], ["leer", { n: 5 }, "2:escritor"]);
    assert.deepEqual(s.auditoria, [["mcp:2:escritor", "mcp:leer", '{"n":5}']]);
    // arguments [] (objeto vacío en PHP) se acepta
    const r2 = await s.pedir(rpc("tools/call", { name: "leer", arguments: [] }));
    assert.equal(r2.json.result.isError, false);
  } finally {
    await s.cerrar();
  }
});

test("tools/call: desconocida, arguments no objeto, solo lectura, límite y validación", async () => {
  const s = await iniciar();
  try {
    let r = await s.pedir(rpc("tools/call", { name: "__proto__" }));
    assert.equal(r.json.error.code, -32602);
    assert.match(r.json.error.message, /Herramienta desconocida: __proto__/);
    r = await s.pedir(rpc("tools/call", { name: "constructor" }));
    assert.equal(r.json.error.code, -32602);
    r = await s.pedir(rpc("tools/call", { name: "leer", arguments: [1, 2] }));
    assert.deepEqual(r.json.error, { code: -32602, message: "arguments debe ser un objeto." });
    r = await s.pedir(rpc("tools/call", { name: "leer", arguments: "x" }));
    assert.equal(r.json.error.code, -32602);
    r = await s.pedir(rpc("tools/call", { name: "escribir", arguments: { texto: "hola" } }), { "X-Intel-Token": TOK_LECTURA });
    assert.deepEqual(r.json.error, { code: -32003, message: "Este token es de solo lectura." });
    r = await s.pedir(rpc("tools/call", { name: "escribir", arguments: { texto: "a", otro: 1 } }));
    assert.equal(r.json.result.isError, true);
    assert.match(r.json.result.content[0].text, /^Argumentos inválidos: .*Campo no permitido: otro/);
    assert.equal(s.auditoria.at(-1)![1], "mcp:escribir");
    assert.match(s.auditoria.at(-1)![2], /^rechazado: /);
    assert.equal(s.llamadas.length, 0);
  } finally {
    await s.cerrar();
  }
  const lleno = await iniciar({ llamadasMinuto: 120 });
  try {
    const r = await lleno.pedir(rpc("tools/call", { name: "leer", arguments: {} }));
    assert.deepEqual(r.json.error, { code: -32029, message: "Límite de llamadas por minuto alcanzado. Esperá un momento." });
    assert.equal(lleno.llamadas.length, 0);
    // tools/list no cuenta para el límite
    assert.equal((await lleno.pedir(rpc("tools/list"))).status, 200);
  } finally {
    await lleno.cerrar();
  }
});

test("tools/call: IntelError → isError; error interno → 500 genérico sin detalles", async () => {
  const s = await iniciar();
  try {
    let r = await s.pedir(rpc("tools/call", { name: "falla" }));
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.result, { isError: true, content: [{ type: "text", text: "El informe no existe." }] });
    assert.deepEqual(s.auditoria.at(-1), ["mcp:2:escritor", "mcp:falla", "error: El informe no existe."]);
    r = await s.pedir(rpc("tools/call", { name: "rompe" }));
    assert.equal(r.status, 500);
    assert.deepEqual(r.json, { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Error interno del servidor." } });
    assert.doesNotMatch(r.texto, /ECONNREFUSED|secreto/);
  } finally {
    await s.cerrar();
  }
});

test("lotes, notificaciones y métodos desconocidos", async () => {
  const s = await iniciar();
  try {
    let r = await s.pedir([rpc("ping", undefined, 1), { jsonrpc: "2.0", method: "notifications/initialized" }, rpc("tools/list", undefined, 2), 5]);
    assert.equal(r.status, 200);
    assert.equal(r.json.length, 3);
    assert.deepEqual(r.json.map((x: any) => x.id), [1, 2, null]);
    assert.deepEqual(r.json[2].error, { code: -32600, message: "Pedido inválido." });
    r = await s.pedir([{ jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", method: "otra" }]);
    assert.equal(r.status, 202);
    assert.equal(r.texto, "");
    r = await s.pedir([]);
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, -32600);
    r = await s.pedir({});
    assert.equal(r.status, 400);
    r = await s.pedir(Array.from({ length: 21 }, (_, i) => rpc("ping", undefined, i)));
    assert.equal(r.status, 400);
    assert.match(r.json.error.message, /máx\. 20/);
    r = await s.pedir({ jsonrpc: "2.0", method: "notifications/cancelled" });
    assert.equal(r.status, 202);
    assert.equal(r.texto, "");
    r = await s.pedir(rpc("resources/list"));
    assert.deepEqual(r.json.error, { code: -32601, message: "Método no soportado: resources/list" });
    r = await s.pedir({ jsonrpc: "1.0", id: 3, method: "ping" });
    assert.deepEqual(r.json, { jsonrpc: "2.0", id: 3, error: { code: -32600, message: "Pedido JSON-RPC inválido." } });
  } finally {
    await s.cerrar();
  }
});

test("GET, DELETE y OPTIONS → 405 Allow: POST (sin CORS)", async () => {
  const s = await iniciar();
  try {
    for (const m of ["GET", "DELETE", "OPTIONS"]) {
      const r = await s.pedir(null, { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" }, m);
      assert.equal(r.status, 405, m);
      assert.equal(r.headers.get("allow"), "POST");
      assert.equal(r.headers.get("access-control-allow-origin"), null);
    }
  } finally {
    await s.cerrar();
  }
});

test("autenticación: falta, inválido, cuenta inactiva o borrada; sin cuenta creadora no vale", async () => {
  const s = await iniciar();
  try {
    let r = await s.pedir(rpc("ping"), {});
    assert.equal(r.status, 401);
    assert.equal(r.json.error.code, -32001);
    assert.equal(r.headers.get("www-authenticate"), 'Bearer realm="underc0de-intel"');
    r = await s.pedir(rpc("ping"), { Authorization: "Bearer xyz" });
    assert.equal(r.status, 401);
    assert.equal(s.demoras(), 0);
    r = await s.pedir(rpc("ping"), { Authorization: `Bearer u0i_${"z".repeat(48)}` });
    assert.equal(r.status, 401);
    assert.equal(r.json.error.message, "Token inválido o revocado.");
    assert.equal(r.headers.get("www-authenticate"), 'Bearer realm="underc0de-intel", error="invalid_token"');
    assert.equal(s.demoras(), 1);
    for (const tok of [TOK_ADMIN_INACTIVO, TOK_ADMIN_BORRADO]) {
      r = await s.pedir(rpc("ping"), { "X-Intel-Token": tok });
      assert.equal(r.status, 401, tok);
    }
    assert.equal(s.demoras(), 3);
    r = await s.pedir(rpc("ping"), { "X-Intel-Token": TOK_IMPORTADO });
    assert.equal(r.status, 401);
    assert.equal(s.demoras(), 4);
    // Una cuenta activa sin páginas de Intelligence: el token vale, pero no ve ni llama nada.
    r = await s.pedir(rpc("tools/list"), { "X-Intel-Token": TOK_ADMIN_EDITOR });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.result.tools, []);
    r = await s.pedir(rpc("tools/call", { name: "leer", arguments: {} }), { "X-Intel-Token": TOK_ADMIN_EDITOR });
    assert.equal(r.json.error.code, -32003);
    assert.match(r.json.error.message, /Tu cuenta no tiene el permiso que necesita esta herramienta \(intel-temas\)/);
    assert.deepEqual(s.auditoria.at(-1), ["mcp:4:editor", "mcp:leer", "rechazado: sin permiso intel-temas"]);
    // Authorization gana sobre X-Intel-Token (como el PHP)
    r = await s.pedir(rpc("tools/list"), { Authorization: `Bearer ${TOK_LECTURA}`, "X-Intel-Token": TOK_ESCRITURA });
    assert.ok(!r.json.result.tools.some((t: any) => t.name === "escribir"));
    assert.deepEqual(s.usos, [4, 4, 1]);
  } finally {
    await s.cerrar();
  }
});

test("permisos de la cuenta: cada herramienta según su página; un cambio vale en el pedido siguiente", async () => {
  const h = hashToken(TOK_ADMIN_EDITOR);
  const antes = TOKENS.get(h)!;
  const s = await iniciar();
  const lista = async () => (await s.pedir(rpc("tools/list"), { "X-Intel-Token": TOK_ADMIN_EDITOR })).json.result.tools.map((t: any) => t.name);
  try {
    TOKENS.set(h, { ...antes, admin_permisos: "intel-temas" });
    assert.deepEqual(await lista(), ["leer"]);
    TOKENS.set(h, { ...antes, admin_permisos: "intel-temas,intel-estudio,intel-informes" });
    assert.deepEqual(await lista(), ["leer", "escribir", "falla", "rompe"]);
    let r = await s.pedir(rpc("tools/call", { name: "escribir", arguments: { texto: "hola" } }), { "X-Intel-Token": TOK_ADMIN_EDITOR });
    assert.equal(r.json.result.isError, false);
    // Le sacan "Estudio": la herramienta desaparece y ya no se puede llamar.
    TOKENS.set(h, { ...antes, admin_permisos: "intel-temas,intel-informes" });
    assert.deepEqual(await lista(), ["leer", "falla", "rompe"]);
    r = await s.pedir(rpc("tools/call", { name: "escribir", arguments: { texto: "hola" } }), { "X-Intel-Token": TOK_ADMIN_EDITOR });
    assert.equal(r.json.error.code, -32003);
    // Desactivan la cuenta: 401.
    TOKENS.set(h, { ...antes, admin_permisos: "intel-temas", admin_status: false });
    r = await s.pedir(rpc("tools/list"), { "X-Intel-Token": TOK_ADMIN_EDITOR });
    assert.equal(r.status, 401);
    // Admin: todo, sin lista.
    TOKENS.set(h, { ...antes, admin_rol: "Admin", admin_permisos: "" });
    assert.deepEqual(await lista(), ["leer", "escribir", "falla", "rompe"]);
  } finally {
    TOKENS.set(h, antes);
    await s.cerrar();
  }
});

test("Origin de otro host → 403; mismo host → ok", async () => {
  const s = await iniciar();
  try {
    let r = await s.pedir(rpc("ping"), { "X-Intel-Token": TOK_ESCRITURA, Origin: "https://evil.example" });
    assert.equal(r.status, 403);
    assert.deepEqual(r.json.error, { code: -32000, message: "Origen no permitido." });
    r = await s.pedir(rpc("ping"), { "X-Intel-Token": TOK_ESCRITURA, Origin: "null" });
    assert.equal(r.status, 403);
    r = await s.pedir(rpc("ping"), { "X-Intel-Token": TOK_ESCRITURA, Origin: "http://127.0.0.1:9999" });
    assert.equal(r.status, 200);
  } finally {
    await s.cerrar();
  }
});

test("cuerpo: JSON inválido → 400; más de 1 MiB → 413; hasta 1 MiB pasa (no lo corta el parser global)", async () => {
  const s = await iniciar();
  try {
    let r = await s.pedir("{no es json");
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, -32700);
    r = await s.pedir('"texto"');
    assert.equal(r.status, 400);
    const grande = JSON.stringify({ ...rpc("ping"), relleno: "x".repeat(500_000) });
    r = await s.pedir(grande);
    assert.equal(r.status, 200);
    r = await s.pedir(JSON.stringify({ ...rpc("ping"), relleno: "x".repeat(1_100_000) }));
    assert.equal(r.status, 413);
    assert.deepEqual(r.json.error, { code: -32600, message: "Mensaje demasiado grande." });
  } finally {
    await s.cerrar();
  }
});

test("módulo deshabilitado → 404", async () => {
  const s = await iniciar({ habilitado: false });
  try {
    const r = await s.pedir(rpc("ping"));
    assert.equal(r.status, 404);
    assert.deepEqual(r.json.error, { code: -32601, message: "Módulo deshabilitado." });
  } finally {
    await s.cerrar();
  }
});
