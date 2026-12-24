import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { AGENTES, TAREAS_AGENTES } from "../../core/estados.js";
import { agentesDir, mdFrontmatter, mdLeer } from "./definiciones.js";
import { trabajoEncolar, type TrabajosDb } from "./trabajos.js";

const ENV_ANTES = { ...process.env };
beforeEach(() => {
  process.env.INTEL_CLAUDE_API_KEY = `sk-ant-${"b".repeat(30)}`;
  process.env.INTEL_CLAUDE_MODELO = "claude-sonnet-5-5";
  process.env.INTEL_AGENTES_MENSUAL_USD = "50";
});
afterEach(() => {
  process.env = { ...ENV_ANTES };
});

const fakeDb = (o: { gasto?: number; estadoRec?: string | null; ocupado?: boolean } = {}) => {
  const altas: any[] = [];
  const db: TrabajosDb = {
    estadoRecomendacion: async () => (o.estadoRec === undefined ? "APPROVED" : o.estadoRec),
    gastoMes: async () => o.gasto ?? 0,
    insertarSiLibre: async (t) => {
      altas.push(t);
      return o.ocupado ? null : 42;
    },
  };
  return { db, altas };
};

test("encolar: tarea desconocida (incluye nombres heredados de Object) y Claude sin configurar", async () => {
  const { db, altas } = fakeDb();
  assert.deepEqual(await trabajoEncolar("nada", "", "manual", "ana", db), { id: null, error: "Tarea desconocida." });
  assert.deepEqual(await trabajoEncolar("__proto__", "", "manual", "ana", db), { id: null, error: "Tarea desconocida." });
  assert.deepEqual(await trabajoEncolar("toString", "", "manual", "ana", db), { id: null, error: "Tarea desconocida." });
  process.env.INTEL_CLAUDE_API_KEY = "sk-ant-corta";
  assert.equal((await trabajoEncolar("informe-mejora", "", "manual", "ana", db)).error, "Falta configurar INTEL_CLAUDE_API_KEY en el .env del backend.");
  assert.equal(altas.length, 0);
});

test("encolar: validación del argumento según la tarea", async () => {
  const { db } = fakeDb();
  const err = async (t: string, a: string) => (await trabajoEncolar(t, a, "manual", "ana", db)).error;
  assert.equal(await err("analisis-diario", "2026-02-30"), "La fecha no es válida.");
  assert.equal(await err("analisis-diario", "ayer"), "La fecha no es válida.");
  assert.equal(await err("analisis-diario", ""), null);
  assert.equal(await err("analisis-diario", " 2026-12-23 "), null);
  assert.equal(await err("preparar-cambios", ""), "Falta la recomendación.");
  assert.equal(await err("preparar-cambios", "1a"), "Falta la recomendación.");
  assert.equal(await err("preparar-cambios", "9".repeat(12)), "Falta la recomendación.");
  assert.equal(await err("redactar-borradores", "6"), "La cantidad tiene que ser un número entre 1 y 5.");
  assert.equal(await err("redactar-borradores", "0"), "La cantidad tiene que ser un número entre 1 y 5.");
  assert.equal(await err("redactar-borradores", "3"), null);
  assert.equal(await err("redactar-borradores", ""), null);
  const foco = "El foco puede tener hasta 40 caracteres, sin símbolos especiales.";
  assert.equal(await err("investigar-contenido", "x".repeat(41)), foco);
  assert.equal(await err("investigar-contenido", "<script>"), foco);
  assert.equal(await err("investigar-contenido", "precio $"), foco);
  assert.equal(await err("investigar-contenido", "a`b"), foco);
  assert.equal(await err("investigar-contenido", "a\u0007b"), foco);
  assert.equal(await err("investigar-contenido", "ñ".repeat(40)), null);
  assert.equal(await err("investigar-contenido", "pentesting web"), null);
});

test("encolar: preparar-cambios solo para recomendaciones aprobadas", async () => {
  const { db } = fakeDb({ estadoRec: "PROPOSED" });
  assert.equal((await trabajoEncolar("preparar-cambios", "7", "manual", "ana", db)).error, "Solo se preparan cambios para recomendaciones aprobadas.");
  const { db: db2 } = fakeDb({ estadoRec: null });
  assert.equal((await trabajoEncolar("preparar-cambios", "7", "manual", "ana", db2)).error, "Solo se preparan cambios para recomendaciones aprobadas.");
});

test("encolar: tope mensual, una a la vez y alta con el modelo configurado", async () => {
  assert.equal(
    (await trabajoEncolar("informe-mejora", "", "manual", "ana", fakeDb({ gasto: 50 }).db)).error,
    "Se alcanzó el tope mensual de gasto en agentes (US$ 50.00). Se puede subir en INTEL_AGENTES_MENSUAL_USD.",
  );
  process.env.INTEL_AGENTES_MENSUAL_USD = "0"; // 0 = sin tope
  assert.equal((await trabajoEncolar("informe-mejora", "", "manual", "ana", fakeDb({ gasto: 999 }).db)).error, null);
  process.env.INTEL_AGENTES_MENSUAL_USD = "50";

  assert.deepEqual(await trabajoEncolar("informe-mejora", "", "manual", "ana", fakeDb({ ocupado: true }).db), {
    id: null,
    error: "Esa tarea ya está en cola o ejecutándose.",
  });

  const { db, altas } = fakeDb({ gasto: 49.99 });
  assert.deepEqual(await trabajoEncolar("informe-mejora", "ignorado", "cron", "cron", db), { id: 42, error: null });
  assert.deepEqual(altas[0], { tarea: "informe-mejora", argumento: "", porArg: false, origen: "cron", usuario: "cron", modelo: "claude-sonnet-5-5" });
  await trabajoEncolar("preparar-cambios", "007", "manual", "ana", db);
  assert.deepEqual(altas[1], { tarea: "preparar-cambios", argumento: "7", porArg: true, origen: "manual", usuario: "ana", modelo: "claude-sonnet-5-5" });
});

/* ---------- Definiciones .md ---------- */

test("frontmatter: claves simples, comillas, CRLF y sin prefijo MCP", () => {
  const [meta, cuerpo] = mdFrontmatter(
    '---\r\nname: inspector\r\ndescription: "Algo: con dos puntos"\r\ntools: mcp__underc0de-intel__a, mcp__underc0de-intel__b\r\nNoValida: x\r\n---\r\nUsá `mcp__underc0de-intel__forum_get_overview`.',
  );
  // Como el PHP: el prefijo se quita del cuerpo; en `tools` lo quita claudeHerramientas().
  assert.deepEqual(meta, { name: "inspector", description: "Algo: con dos puntos", tools: "mcp__underc0de-intel__a, mcp__underc0de-intel__b" });
  assert.equal(cuerpo, "Usá `forum_get_overview`.");
  assert.deepEqual(mdFrontmatter("sin frontmatter"), [{}, "sin frontmatter"]);
});

test("definiciones: lista blanca de rutas", () => {
  for (const mal of ["../package.json", "agents/../CLAUDE.md", "agents/Inspector.md", "agents/x.txt", "otros/x.md", "claude.md", "/etc/passwd", "agents/inexistente.md"]) {
    assert.throws(() => mdLeer(mal), (e: any) => e.message === `Falta la definición ${mal}`);
  }
});

test("definiciones: están todas en el repo (cada agente y cada tarea) y se leen desde src/", () => {
  const dir = agentesDir();
  assert.ok(dir.endsWith(path.join("src", "modules", "intel", "agentes")));
  const [, reglas] = mdLeer("CLAUDE.md");
  assert.ok(reglas.length > 100);
  for (const agente of Object.keys(AGENTES)) {
    const [meta, cuerpo] = mdLeer(`agents/${agente}.md`);
    assert.equal(meta.name, agente);
    assert.ok(meta.tools?.includes("mcp__underc0de-intel__agents_run_start"), agente);
    assert.ok(!cuerpo.includes("mcp__underc0de-intel__"));
  }
  for (const tarea of Object.keys(TAREAS_AGENTES)) {
    const [meta] = mdLeer(`commands/${tarea}.md`);
    assert.ok(meta["allowed-tools"].includes("mcp__underc0de-intel__*"), tarea);
  }
  assert.ok(readdirSync(path.join(dir, "commands")).includes("informe-semanal.md"));
});
