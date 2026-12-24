import assert from "node:assert/strict";
import test from "node:test";
import type { TrabajoFila } from "./claude.js";
import { procesarCola, type ColaDb } from "./cola.js";
import { cronEjecutar, registrarProgramadas, type CronDeps, type CronLib } from "./programadas.js";

/* ---------- Registro de los cron ---------- */

const fakeCron = () => {
  const tareas: Array<{ expr: string; opts: any; fn: () => unknown }> = [];
  const lib: CronLib = { schedule: (expr, fn, opts) => tareas.push({ expr, fn, opts }) };
  return { lib, tareas };
};

test("cron: no registra nada con INTEL_CRON_ENABLED apagado o el módulo deshabilitado", () => {
  for (const flags of [
    { cron: () => false, habilitado: () => true },
    { cron: () => true, habilitado: () => false },
  ]) {
    const { lib, tareas } = fakeCron();
    assert.deepEqual(registrarProgramadas(lib, async () => undefined, flags), []);
    assert.equal(tareas.length, 0);
  }
});

test("cron: con la bandera registra diario 07:15, semanal lunes 07:30 y mensual día 1 07:45 en hora de Argentina", async () => {
  const { lib, tareas } = fakeCron();
  const corridos: string[] = [];
  const r = registrarProgramadas(lib, async (t) => void corridos.push(t), { cron: () => true, habilitado: () => true });
  assert.deepEqual(r, ["diario", "semanal", "mensual"]);
  assert.deepEqual(
    tareas.map((t) => [t.expr, t.opts.timezone]),
    [
      ["15 7 * * *", "America/Argentina/Buenos_Aires"],
      ["30 7 * * 1", "America/Argentina/Buenos_Aires"],
      ["45 7 1 * *", "America/Argentina/Buenos_Aires"],
    ],
  );
  for (const t of tareas) await t.fn();
  assert.deepEqual(corridos, ["diario", "semanal", "mensual"]);
});

test("cron: las expresiones son válidas para node-cron", async () => {
  const cron = (await import("node-cron")).default;
  for (const e of ["15 7 * * *", "30 7 * * 1", "45 7 1 * *", "* * * * *"]) assert.ok(cron.validate(e), e);
});

test("cron: un error en la tarea se loguea y no tumba el proceso", async () => {
  const { lib, tareas } = fakeCron();
  registrarProgramadas(lib, async () => {
    throw new Error("puente caído");
  }, { cron: () => true, habilitado: () => true });
  const errOriginal = console.error;
  const errores: unknown[] = [];
  console.error = (...a: unknown[]) => void errores.push(a);
  try {
    await tareas[0].fn();
  } finally {
    console.error = errOriginal;
  }
  assert.equal(errores.length, 1);
});

/* ---------- Ejecución de un informe (cron.php) ---------- */

const cronDeps = (o: { automatico?: boolean; configurado?: boolean; errorEncolar?: string } = {}) => {
  const pasos: string[] = [];
  const lineas: string[] = [];
  const deps: CronDeps = {
    vaciarCache: async () => void pasos.push("cache"),
    generar: (async (tipo: string, hasta: string | null, por: string) => {
      pasos.push(`generar ${tipo} ${hasta} ${por}`);
      return { id: 9, periodo: { desde: "2026-11-01", hasta: "2026-11-30" }, alertas: [{ nivel: "alta", texto: "cayó" }] };
    }) as any,
    auditar: async (actor, accion, detalle) => void pasos.push(`auditar ${actor.usuario} ${accion} ${detalle}`),
    limpiarAuditoria: async () => void pasos.push("limpiar"),
    automatico: () => o.automatico ?? true,
    configurado: () => o.configurado ?? true,
    encolar: async (t, a, origen, u) => {
      pasos.push(`encolar ${t} '${a}' ${origen} ${u}`);
      return o.errorEncolar ? { id: null, error: o.errorEncolar } : { id: 3, error: null };
    },
    log: (l) => void lineas.push(l),
  };
  return { deps, pasos, lineas };
};

test("informe: vacía la caché, genera, audita, limpia y encola el informe de mejora el día 1", async () => {
  const { deps, pasos, lineas } = cronDeps();
  await cronEjecutar("mensual", null, deps);
  assert.deepEqual(pasos, [
    "cache",
    "generar mensual null cron",
    "auditar cron cron_informe mensual 2026-11-01…2026-11-30 · 1 alertas",
    "limpiar",
    "encolar informe-mejora '' cron cron",
  ]);
  assert.deepEqual(lineas, [
    "Informe mensual #9 (2026-11-01 … 2026-11-30) · 1 alertas",
    "  [alta] cayó",
    "Informe de mejora encolado (#3)",
  ]);
});

test("informe: no encola con fecha manual, sin automático, sin Claude o si no es mensual", async () => {
  for (const [tipo, hasta, o] of [
    ["mensual", "2026-10-31", {}],
    ["mensual", null, { automatico: false }],
    ["mensual", null, { configurado: false }],
    ["diario", null, {}],
    ["semanal", null, {}],
  ] as const) {
    const { deps, pasos } = cronDeps(o);
    await cronEjecutar(tipo, hasta, deps);
    assert.ok(!pasos.some((p) => p.startsWith("encolar")), `${tipo} ${hasta} ${JSON.stringify(o)}`);
  }
  const { deps, lineas } = cronDeps({ errorEncolar: "Esa tarea ya está en cola o ejecutándose." });
  await cronEjecutar("mensual", null, deps);
  assert.equal(lineas.at(-1), "Informe de mejora no encolado: Esa tarea ya está en cola o ejecutándose.");
});

test("informe: valida tipo y fecha", async () => {
  const { deps, pasos } = cronDeps();
  await assert.rejects(cronEjecutar("anual" as any, null, deps), /Uso/);
  await assert.rejects(cronEjecutar("diario", "2026-13-01", deps), /Fecha inválida/);
  assert.equal(pasos.length, 0);
});

/* ---------- Cola (agentes_worker.php) ---------- */

const fakeCola = (o: { pendientes: TrabajoFila[]; cortadosDesde?: Date | null; tomaFalla?: number[] }) => {
  const pasos: string[] = [];
  const cola = [...o.pendientes];
  const db: ColaDb = {
    inicioCortados: async () => o.cortadosDesde ?? null,
    cerrarEjecucionesCortadas: async (d) => void pasos.push(`cerrar ${d.toISOString()}`),
    marcarCortados: async () => {
      pasos.push("cortados");
      return o.cortadosDesde ? 1 : 0;
    },
    cancelarNoEmpezados: async () => {
      pasos.push("cancelar-no-empezados");
      return 0;
    },
    siguientePendiente: async () => cola[0] ?? null,
    tomar: async (id) => {
      cola.shift();
      pasos.push(`tomar ${id}`);
      return !(o.tomaFalla ?? []).includes(id);
    },
    marcarSinClave: async (id) => void pasos.push(`sin-clave ${id}`),
  };
  return { db, pasos };
};
const T = (id: number): TrabajoFila => ({ id, tarea: "informe-mejora", argumento: "", modelo: "claude-opus-5-5" });

test("cola: recupera cortados, cancela los no empezados, toma en orden y ejecuta", async () => {
  const desde = new Date("2026-12-24T10:00:00Z");
  const { db, pasos } = fakeCola({ pendientes: [T(1), T(2), T(3)], cortadosDesde: desde, tomaFalla: [2] });
  const ejecutados: number[] = [];
  const r = await procesarCola({ db, ejecutar: async (t) => void ejecutados.push(t.id), configurado: () => true, ahora: () => 0 });
  assert.deepEqual(r, { ejecutados: 2, recuperados: 1 });
  assert.deepEqual(ejecutados, [1, 3]);
  assert.deepEqual(pasos.slice(0, 3), [`cerrar ${desde.toISOString()}`, "cortados", "cancelar-no-empezados"]);
  assert.equal(pasos.filter((p) => p === "cancelar-no-empezados").length, 4);
});

test("cola: sin API key marca error; respeta el límite de tiempo y el apagado", async () => {
  const a = fakeCola({ pendientes: [T(1)] });
  const ej: number[] = [];
  await procesarCola({ db: a.db, ejecutar: async (t) => void ej.push(t.id), configurado: () => false, ahora: () => 0 });
  assert.equal(ej.length, 0);
  assert.ok(a.pasos.includes("sin-clave 1"));

  let reloj = 0;
  const b = fakeCola({ pendientes: [T(1), T(2)] });
  await procesarCola({
    db: b.db,
    ejecutar: async (t) => {
      ej.push(t.id);
      reloj += 3001 * 1000;
    },
    configurado: () => true,
    ahora: () => reloj,
  });
  assert.deepEqual(ej, [1]);

  const c = fakeCola({ pendientes: [T(5)] });
  await procesarCola({ db: c.db, ejecutar: async (t) => void ej.push(t.id), configurado: () => true, ahora: () => 0, detener: () => true });
  assert.deepEqual(ej, [1]);
  assert.ok(!c.pasos.includes("cancelar-no-empezados"));
});
