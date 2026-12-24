import assert from "node:assert/strict";
import test from "node:test";
import { extraerTopicId, foroMcp, foroMcpInterpretar } from "./foroMcp.js";
import { http_, type HttpOpciones } from "./http.js";

const resp = (status: number, body: string, extra: Partial<{ error: string | null; cortado: boolean }> = {}) => ({
  status,
  body,
  error: extra.error ?? null,
  cortado: extra.cortado ?? false,
});
const datosDe = (r: ReturnType<typeof foroMcpInterpretar>) => (r.ok ? r.datos : r.mensaje);
const ok = (result: unknown) => JSON.stringify({ jsonrpc: "2.0", id: "x", result });

test("interpretar: sin respuesta o 5xx sin JSON → incierto", () => {
  assert.deepEqual(foroMcpInterpretar(resp(0, "", { error: "timeout" })), { ok: false, mensaje: "Sin respuesta del foro: timeout", incierto: true });
  assert.deepEqual(foroMcpInterpretar(resp(502, "<html>Bad gateway</html>")), { ok: false, mensaje: "El foro respondió HTTP 502", incierto: true });
  assert.equal(foroMcpInterpretar(resp(200, "", { cortado: true })).incierto, true);
});

test("interpretar: errores del foro no son inciertos", () => {
  assert.deepEqual(foroMcpInterpretar(resp(401, "nope")), { ok: false, mensaje: "El foro rechazó el pedido: HTTP 401", incierto: false });
  assert.deepEqual(foroMcpInterpretar(resp(200, JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "board inválido" } }))), {
    ok: false,
    mensaje: "El foro rechazó el pedido: board inválido",
    incierto: false,
  });
  // 500 con JSON-RPC de error: el foro contestó, no es incierto
  assert.equal(foroMcpInterpretar(resp(500, JSON.stringify({ error: { message: "x" } }))).incierto, false);
  assert.deepEqual(foroMcpInterpretar(resp(200, ok({ isError: true, content: [{ type: "text", text: "Sin permiso" }] }))), {
    ok: false,
    mensaje: "El foro devolvió un error: Sin permiso",
    incierto: false,
  });
});

test("interpretar: structuredContent, texto JSON, texto plano y SSE", () => {
  assert.deepEqual(foroMcpInterpretar(resp(200, ok({ structuredContent: { topic_id: 5 }, content: [] }))), {
    ok: true,
    datos: { topic_id: 5 },
    incierto: false,
  });
  assert.deepEqual(datosDe(foroMcpInterpretar(resp(200, ok({ content: [{ type: "text", text: '{"id_topic":' }, { type: "image" }, { type: "text", text: "7}" }] })))), {
    id_topic: 7,
  });
  assert.deepEqual(datosDe(foroMcpInterpretar(resp(200, ok({ content: [{ type: "text", text: "Tema creado" }] })))), { texto: "Tema creado" });
  const sse = `event: message\r\ndata: ${ok({ structuredContent: { ok: 1 } })}\r\n\r\n`;
  assert.deepEqual(foroMcpInterpretar(resp(200, sse)), { ok: true, datos: { ok: 1 }, incierto: false });
});

test("extraerTopicId: formatos del plugin del foro", () => {
  assert.equal(extraerTopicId({ topic_id: 123 }), 123);
  assert.equal(extraerTopicId({ result: { id_topic: "456" } }), 456);
  assert.equal(extraerTopicId({ topic: 9, id: 3 }), 9);
  assert.equal(extraerTopicId({ url: "https://underc0de.org/foro/index.php?topic=789.0" }), 789);
  assert.equal(extraerTopicId({ id: 11 }), 11);
  assert.equal(extraerTopicId("Creado: index.php?topic=42.0"), 42);
  assert.equal(extraerTopicId({ texto: "ok" }), null);
  assert.equal(extraerTopicId(null), null);
});

test("foroMcp: JSON-RPC tools/call con Bearer, X-Api-Key y MCP-Protocol-Version; solo https", async () => {
  const antes = { ...process.env };
  process.env.INTEL_FORO_MCP_URL = "https://foro.test/mcp.php";
  process.env.INTEL_FORO_MCP_KEY = "clave-de-prueba";
  delete process.env.INTEL_PERMITIR_HTTP;
  const vistos: Array<[string, HttpOpciones | undefined]> = [];
  http_.usar(async (url, o) => {
    vistos.push([url, o]);
    return { status: 200, headers: {}, body: ok({ structuredContent: { topic_id: 1 } }), cortado: false, error: null, ms: 1 };
  });
  try {
    const r = await foroMcp("create_topic", { board_id: 2, subject: "Hola", body: "Cuerpo" });
    assert.deepEqual(r, { ok: true, datos: { topic_id: 1 }, incierto: false });
    const [url, o] = vistos[0];
    assert.equal(url, "https://foro.test/mcp.php");
    assert.equal(o?.method, "POST");
    assert.equal(o?.timeoutMs, 40_000);
    assert.equal(o?.permitirHttp, false);
    assert.equal(o?.headers?.Authorization, "Bearer clave-de-prueba");
    assert.equal(o?.headers?.["X-Api-Key"], "clave-de-prueba");
    assert.equal(o?.headers?.["MCP-Protocol-Version"], "2025-06-18");
    assert.equal(o?.headers?.Accept, "application/json, text/event-stream");
    const cuerpo = JSON.parse(String(o?.body));
    assert.equal(cuerpo.jsonrpc, "2.0");
    assert.equal(cuerpo.method, "tools/call");
    assert.match(cuerpo.id, /^[0-9a-f]{12}$/);
    assert.deepEqual(cuerpo.params, { name: "create_topic", arguments: { board_id: 2, subject: "Hola", body: "Cuerpo" } });
  } finally {
    http_.usar(null);
    process.env = antes;
  }
});
