import { IntelError } from "../../core/errores.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { IntelActor } from "../auditoria.js";
import * as agentes from "./agentes.js";
import * as cambios from "./cambios.js";
import * as configuracion from "./configuracion.js";
import * as misTokens from "../mcp/misTokens.js";
import * as estudio from "./estudio.js";
import * as oportunidades from "./oportunidades.js";
import * as plan from "./plan.js";
import * as recs from "./recomendaciones.js";
import type { SeccionCtx } from "./tipos.js";

/**
 * Acciones de las secciones de flujo con las funciones de datos reemplazadas (sin base ni red):
 * qué función se llama, con qué datos, qué se audita y qué responde.
 */

const ACTOR: IntelActor = { id: 7, usuario: "ana", ip: "1.2.3.4" };
const ctx = (body: Record<string, unknown> = {}, query: Record<string, unknown> = {}): SeccionCtx => ({ body, query, actor: ACTOR });
const H = "b".repeat(64);

/** Reemplaza funciones de un objeto dep y devuelve cómo restaurarlas. */
const mock = <T extends Record<string, any>>(dep: T, cambios: Partial<T>) => {
  const antes = { ...dep };
  Object.assign(dep, cambios);
  return () => Object.assign(dep, antes);
};

const auditorias = () => {
  const lista: Array<[string, string]> = [];
  return { lista, auditar: async (_a: IntelActor, accion: string, detalle = "") => void lista.push([accion, detalle]) };
};

const falla = async (p: Promise<unknown>, fragmento: string, status = 400) =>
  assert.rejects(p, (e: any) => {
    assert.equal(e.status, status);
    assert.ok(e.message.includes(fragmento), `"${e.message}" incluye "${fragmento}"`);
    return true;
  });

test("plan_aplicar: PROPUESTO → aprueba con la huella que vio el admin y aplica; APROBADO → aplica", async () => {
  const au = auditorias();
  const llamadas: unknown[][] = [];
  const restaurar = mock(plan.dep, {
    auditar: au.auditar,
    cambio: (async (id: number) => (id === 1 ? { id: 1, estado: "PROPUESTO" } : id === 2 ? { id: 2, estado: "APROBADO" } : null)) as any,
    cambioAprobarYAplicar: (async (...a: unknown[]) => (llamadas.push(["aprobarYAplicar", ...a.slice(0, 3)]), null)) as any,
    cambioAplicar: (async (...a: unknown[]) => (llamadas.push(["aplicar", ...a.slice(0, 2)]), null)) as any,
  });
  try {
    const r = await plan.seccion.acciones!.plan_aplicar(ctx({ id: "1", huella: H }));
    assert.equal(r.tipo, "ok");
    assert.ok(r.mensaje.includes("ya está publicado"));
    await plan.seccion.acciones!.plan_aplicar(ctx({ id: 2, huella: "manipulada" }));
    // huella con formato inválido → '' (la función de cambios la rechaza)
    await plan.seccion.acciones!.plan_aplicar(ctx({ id: 1, huella: "<x>" }));
    assert.deepEqual(llamadas, [
      ["aprobarYAplicar", 1, H, "ana"],
      ["aplicar", 2, "ana"],
      ["aprobarYAplicar", 1, "", "ana"],
    ]);
    assert.deepEqual(au.lista[0], ["plan_aplicar", "#1 por ana"]);
    await falla(plan.seccion.acciones!.plan_aplicar(ctx({ id: 3 })), "El cambio no existe", 404);
    await falla(plan.seccion.acciones!.plan_aplicar(ctx({})), "Falta el id");
  } finally {
    restaurar();
  }
});

test("plan: el error de la función se muestra y no se audita; 'cambió' → 409", async () => {
  const au = auditorias();
  const restaurar = mock(plan.dep, {
    auditar: au.auditar,
    cambioDescartar: (async () => "La propuesta cambió mientras la revisabas.") as any,
  });
  try {
    await falla(plan.seccion.acciones!.plan_descartar(ctx({ id: 4 })), "cambió", 409);
    assert.equal(au.lista.length, 0);
  } finally {
    restaurar();
  }
});

test("plan_hecho: APPROVED → IN_PROGRESS → IMPLEMENTED con fecha, métrica (evidencia) y ventana", async () => {
  const au = auditorias();
  const pasos: unknown[][] = [];
  const restaurar = mock(plan.dep, {
    auditar: au.auditar,
    evidencia: async () => "",
    hoy: () => "2026-12-24",
    recTransicion: (async (id: number, nuevo: string, extra?: unknown) => {
      pasos.push([id, nuevo, extra]);
      return nuevo === "APPROVED" ? "No se puede pasar de APPROVED a APPROVED." : null;
    }) as any,
  });
  try {
    const r = await plan.seccion.acciones!.plan_hecho(ctx({ id: 8 }));
    assert.ok(r.mensaje.includes("Marcada como hecha"));
    assert.deepEqual(pasos, [
      [8, "APPROVED", undefined],
      [8, "IN_PROGRESS", undefined],
      [8, "IMPLEMENTED", { fecha_implementacion: "2026-12-24", metrica_inicial: "Sin dato previo", ventana_medicion: "28 días" }],
    ]);
    pasos.length = 0;
    await plan.seccion.acciones!.plan_descartar_tarea(ctx({ id: 8 }));
    assert.deepEqual(pasos, [[8, "REJECTED", { motivo_rechazo: "Descartada desde el Plan del mes." }]]);
    assert.deepEqual(au.lista, [
      ["plan_hecho", "#8 por ana"],
      ["plan_descartar_tarea", "#8 por ana"],
    ]);
  } finally {
    restaurar();
  }
});

test("cambios: cada acción irreversible exige su confirmación; aprobar usa la huella exacta", async () => {
  const llamadas: unknown[][] = [];
  const restaurar = mock(cambios.dep, {
    cambioAprobar: (async (...a: unknown[]) => (llamadas.push(["aprobar", ...a.slice(0, 3)]), null)) as any,
    cambioAplicar: (async (...a: unknown[]) => (llamadas.push(["aplicar", ...a.slice(0, 2)]), null)) as any,
    cambioRevertir: (async (...a: unknown[]) => (llamadas.push(["revertir", ...a.slice(0, 2)]), null)) as any,
    cambioRechazar: (async (id: number, motivo: string) => (motivo === "" ? "Indicá el motivo del rechazo." : (llamadas.push(["rechazar", id, motivo]), null))) as any,
  });
  try {
    const a = cambios.seccion.acciones!;
    await falla(a.cambio_aprobar(ctx({ id: 1, huella: H })), "Marcá que revisaste");
    await falla(a.cambio_aplicar(ctx({ id: 1 })), "Confirmá que querés aplicar");
    await falla(a.cambio_revertir(ctx({ id: 1, confirmo_revertir: false })), "Confirmá que querés deshacer");
    await falla(a.cambio_rechazar(ctx({ id: 1, motivo: "   " })), "motivo");
    assert.equal(llamadas.length, 0);
    await a.cambio_aprobar(ctx({ id: 1, huella: H, confirmo: true }));
    await a.cambio_aplicar(ctx({ id: 1, confirmo_aplicar: "1" }));
    await a.cambio_revertir(ctx({ id: 1, confirmo_revertir: true }));
    const r = await a.cambio_rechazar(ctx({ id: 1, motivo: " no convence " }));
    assert.equal(r.mensaje, "Propuesta rechazada.");
    assert.deepEqual(llamadas, [
      ["aprobar", 1, H, "ana"],
      ["aplicar", 1, "ana"],
      ["revertir", 1, "ana"],
      ["rechazar", 1, "no convence"],
    ]);
  } finally {
    restaurar();
  }
});

test("cambios: diferencias por línea por tipo de acción", () => {
  const diff = (a: string, b: string) => [["-", a], ["+", b]] as Array<[string, string]>;
  const [t, d, f] = cambios.accionesConDiff(
    [
      { tipo: "editar_tema", antes: { titulo: "A", cuerpo: "x" }, despues: { titulo: "B", cuerpo: "x" } },
      { tipo: "descripcion_foro", antes: { descripcion: "d1" }, despues: { descripcion: "d2" } },
      { tipo: "fijar_tema", antes: { fijo: false }, despues: { fijo: true } },
    ],
    diff as any,
  );
  assert.deepEqual(t.diff, { titulo: [["-", "A"], ["+", "B"]] });
  assert.deepEqual(d.diff, { descripcion: [["-", "d1"], ["+", "d2"]] });
  assert.deepEqual(f.diff, {});
  assert.deepEqual(cambios.parseAcciones('[{"tipo":"x"}]'), [{ tipo: "x" }]);
  assert.deepEqual(cambios.parseAcciones("roto"), []);
});

test("rec_estado: valida, transiciona con los extra y audita", async () => {
  const au = auditorias();
  const pasos: unknown[][] = [];
  const restaurar = mock(recs.dep, {
    auditar: au.auditar,
    recTransicion: (async (...a: unknown[]) => (pasos.push(a), null)) as any,
  });
  try {
    const r = await recs.seccion.acciones!.rec_estado(ctx({ id: 3, nuevo: "REJECTED", motivo_rechazo: " no aplica " }));
    assert.equal(r.mensaje, "Recomendación actualizada: Rechazada.");
    assert.deepEqual(pasos, [[3, "REJECTED", { motivo_rechazo: "no aplica" }]]);
    assert.deepEqual(au.lista, [["recomendacion_estado", "#3 → REJECTED"]]);
    await falla(recs.seccion.acciones!.rec_estado(ctx({ id: 3, nuevo: "HACKED" })), "Estado inválido");
  } finally {
    restaurar();
  }
});

test("preparar_cambios: encola con el usuario del admin y devuelve el trabajo", async () => {
  const au = auditorias();
  const restaurar = mock(recs.dep, {
    auditar: au.auditar,
    trabajoEncolar: (async (tarea: string, arg: string, origen: string, usuario: string) => {
      assert.deepEqual([tarea, arg, origen, usuario], ["preparar-cambios", "12", "manual", "ana"]);
      return { id: 55, error: null };
    }) as any,
  });
  try {
    const r = await recs.seccion.acciones!.preparar_cambios(ctx({ id: "12" }));
    assert.equal(r.trabajo, 55);
    assert.deepEqual(au.lista, [["agentes_encolar", "preparar-cambios rec #12 #55"]]);
    recs.dep.trabajoEncolar = (async () => ({ id: null, error: "Solo se preparan cambios para recomendaciones aprobadas." })) as any;
    await falla(recs.seccion.acciones!.preparar_cambios(ctx({ id: 12 })), "aprobadas");
  } finally {
    restaurar();
  }
});

test("rec_aprobar_todo: aprueba, no prepara las del staff, tope de 10 y avisa el primer error", async () => {
  const au = auditorias();
  const encoladas: string[] = [];
  const restaurar = mock(recs.dep, {
    auditar: au.auditar,
    claudeConfigurado: () => true,
    recTransicion: (async (id: number) => (id === 2 ? "No se puede pasar de REJECTED a APPROVED." : null)) as any,
    trabajoEncolar: (async (_t: string, arg: string) => {
      if (arg === "4") return { id: null, error: "Esa tarea ya está en cola o ejecutándose." };
      encoladas.push(arg);
      return { id: 1, error: null };
    }) as any,
  });
  try {
    const pend = [
      { id: 1, responsable: "agente" },
      { id: 2, responsable: "agente" },
      { id: 3, responsable: "staff" },
      { id: 4, responsable: null },
      ...Array.from({ length: 12 }, (_, i) => ({ id: 10 + i, responsable: "agente" })),
    ];
    const r = await recs.aprobarPendientes("seo", pend, ctx());
    assert.equal(r.aprobadas, 15);
    assert.equal(r.preparando, 10);
    assert.deepEqual(encoladas, ["1", "10", "11", "12", "13", "14", "15", "16", "17", "18"]);
    assert.ok(r.mensaje.startsWith("Aprobadas: 15. El ejecutor está preparando los cambios de 10"));
    assert.ok(r.mensaje.endsWith("Aviso: Esa tarea ya está en cola o ejecutándose."));
    assert.deepEqual(au.lista, [["recomendaciones_aprobar_todo", "seo: 15 aprobadas, 10 a preparar"]]);
    // Sin API key de Claude solo aprueba.
    recs.dep.claudeConfigurado = () => false;
    const r2 = await recs.aprobarPendientes("recomendaciones", [{ id: 1, responsable: "agente" }], ctx());
    assert.equal(r2.preparando, 0);
  } finally {
    restaurar();
  }
});

test("oportunidades: solo las 'nueva'; pedir redacción crea el borrador IDEA", async () => {
  const au = auditorias();
  const restaurar = mock(oportunidades.dep, {
    auditar: au.auditar,
    oportunidad: (async (id: number) => (id === 1 ? { id: 1, estado: "nueva", titulo: "Nmap a fondo" } : { id, estado: "descartada" })) as any,
    aBorrador: (async (id: number, titulo: string, usuario: string) => {
      assert.deepEqual([id, titulo, usuario], [1, "Nmap a fondo", "ana"]);
      return 77;
    }) as any,
    descartar: async () => true,
  });
  try {
    const r = await oportunidades.seccion.acciones!.op_borrador(ctx({ id: 1 }));
    assert.equal(r.borrador, 77);
    assert.equal(r.mensaje, "Se creó el borrador #77 en estado IDEA. El agente redactor lo va a completar.");
    await falla(oportunidades.seccion.acciones!.op_descartar(ctx({ id: 2 })), "ya fue procesada");
    await oportunidades.seccion.acciones!.op_descartar(ctx({ id: 1 }));
    assert.deepEqual(au.lista, [
      ["oportunidad_a_borrador", "#1 → borrador #77"],
      ["oportunidad_descartada", "#1"],
    ]);
  } finally {
    restaurar();
  }
});

test("estudio: guardar valida con el esquema; estado APPROVED pasa la versión aprobada; publicar exige confirmación", async () => {
  const au = auditorias();
  const B = { id: 5, estado: "READY_FOR_APPROVAL", version: 2, board_id: 3, titulo: "Título suficiente", contenido: "y".repeat(250) };
  let editado: unknown = null;
  let transicion: unknown[] = [];
  let publicado = false;
  const restaurar = mock(estudio.dep, {
    auditar: au.auditar,
    borrador: (async (id: number) => (id === 5 ? B : null)) as any,
    borradorEditar: (async (d: unknown, autor: string) => ((editado = [d, autor]), null)) as any,
    borradorTransicion: (async (...a: unknown[]) => ((transicion = a), null)) as any,
    publicarBorrador: (async () => ((publicado = true), null)) as any,
  });
  try {
    const a = estudio.seccion.acciones!;
    await falla(a.guardar(ctx({ id: 9 })), "no existe", 404);
    await falla(a.guardar(ctx({ id: 5, titulo: "corto" })), "titulo necesita al menos 8 caracteres");
    await a.guardar(ctx({ id: 5, titulo: "Un título nuevo", board_id: "4", estado: "PUBLISHED" }));
    assert.deepEqual(editado, [{ id: 5, titulo: "Un título nuevo", board_id: 4 }, "ana"]);

    await a.estado(ctx({ id: 5, nuevo: "APPROVED", version: 2, confirmo: true }));
    assert.equal(transicion[1], "APPROVED");
    assert.equal(transicion[2], "admin");
    assert.equal(transicion[4], "aprobada la versión 2");
    assert.equal((transicion[5] as any).version_aprobada, 2);
    assert.deepEqual(au.lista.at(-1), ["borrador_estado", "#5 → APPROVED (aprobada la versión 2)"]);

    await falla(a.publicar(ctx({ id: 5 })), "Confirmá la publicación");
    assert.equal(publicado, false);
    const r = await a.publicar(ctx({ id: 5, confirmo_publicar: true }));
    assert.equal(r.mensaje, "Publicado en el foro.");
    assert.equal(publicado, true);
  } finally {
    restaurar();
  }
});

test("estudio: el admin no puede llevar un borrador a estados del sistema", () => {
  assert.deepEqual(estudio.siguientesAdmin("APPROVED"), ["DRAFT", "CANCELLED"]);
  assert.deepEqual(estudio.siguientesAdmin("PUBLISHING"), []);
  assert.deepEqual(estudio.siguientesAdmin("READY_FOR_APPROVAL"), ["APPROVED", "REJECTED", "DRAFT"]);
});

test("agentes: tarea de lista cerrada, encola y audita; cancelar delega", async () => {
  const au = auditorias();
  let cancelado: unknown = null;
  const restaurar = mock(agentes.dep, {
    auditar: au.auditar,
    trabajoEncolar: (async (tarea: string, arg: string) => ({ id: 31, error: null, _t: [tarea, arg] })) as any,
    trabajoCancelar: (async (id: number) => ((cancelado = id), null)) as any,
  });
  try {
    const a = agentes.seccion.acciones!;
    await falla(a.agente_ejecutar(ctx({ tarea: "constructor" })), "Tarea desconocida");
    await falla(a.agente_ejecutar(ctx({ tarea: "__proto__" })), "Tarea desconocida");
    const r = await a.agente_ejecutar(ctx({ tarea: "investigar-contenido", argumento: " pentesting web " }));
    assert.equal(r.trabajo, 31);
    assert.deepEqual(au.lista, [["agentes_encolar", "investigar-contenido (pentesting web) #31"]]);
    const c = await a.agente_cancelar(ctx({ id: "31" }));
    assert.equal(cancelado, 31);
    assert.equal(c.trabajo, 31);
  } finally {
    restaurar();
  }
});

test("mis tokens: crea para la propia cuenta; el token en claro solo en la respuesta, nunca en la auditoría", async () => {
  const au = auditorias();
  const PLANO = "u0i_" + "c".repeat(48);
  let actorRecibido: IntelActor | null = null;
  const restaurar = mock(misTokens.dep, {
    auditar: au.auditar,
    tokenCrear: (async (d: { nombre: string; permiteEscritura: boolean; password: string }, actor: IntelActor) => {
      assert.deepEqual(d, { nombre: "claude-code", permiteEscritura: false, password: "clave-actual" });
      actorRecibido = actor;
      return { id: 4, token: PLANO, prefijo: PLANO.slice(0, 12) };
    }) as any,
  });
  try {
    await falla(misTokens.miTokenCrear({ nombre: "x" }, ACTOR), "entre 3 y 40");
    await falla(misTokens.miTokenCrear({ nombre: "claude-code", escritura: "si" }, ACTOR), "true o false");
    await falla(misTokens.miTokenCrear({ nombre: "claude-code", password: "x" }, { ...ACTOR, id: null }), "tu cuenta", 401);
    await falla(misTokens.miTokenCrear({ nombre: "claude-code" }, ACTOR), "contraseña");
    const r = await misTokens.miTokenCrear({ nombre: "claude-code", escritura: false, password: "clave-actual" }, ACTOR);
    assert.equal(actorRecibido, ACTOR);
    assert.deepEqual(r.token, {
      id: 4,
      nombre: "claude-code",
      prefijo: PLANO.slice(0, 12),
      token: PLANO,
      comando: `claude mcp add --transport http underc0de-intel https://api.underc0de.net/api/v1/gestion/intel/mcp --header "X-Intel-Token: ${PLANO}"`,
      escritura: false,
    });
    assert.ok(!r.mensaje.includes(PLANO));
    assert.deepEqual(au.lista, [["crear_token_mcp", "claude-code (solo lectura) id 4"]]);
    assert.ok(!JSON.stringify(au.lista).includes(PLANO) && !JSON.stringify(au.lista).includes("clave-actual"));
  } finally {
    restaurar();
  }
});

test("mis tokens: una contraseña incorrecta queda auditada (sin la contraseña)", async () => {
  const au = auditorias();
  const restaurar = mock(misTokens.dep, {
    auditar: au.auditar,
    tokenCrear: (async () => {
      throw new IntelError("La contraseña no es correcta.", 403);
    }) as any,
  });
  try {
    await falla(misTokens.miTokenCrear({ nombre: "claude-code", password: "adivinanza" }, ACTOR), "no es correcta", 403);
    assert.deepEqual(au.lista, [["crear_token_mcp", "rechazado: contraseña incorrecta (claude-code)"]]);
    assert.ok(!JSON.stringify(au.lista).includes("adivinanza"));
  } finally {
    restaurar();
  }
});

test("mis tokens: lista y revoca solo los de la propia cuenta", async () => {
  const au = auditorias();
  const pedidos: unknown[] = [];
  const restaurar = mock(misTokens.dep, {
    auditar: au.auditar,
    tokensListar: (async (cuenta?: number) => {
      pedidos.push(["listar", cuenta]);
      return [{ id: 2, nombre: "n", prefijo: "u0i_x", hash: "f".repeat(64), permite_escritura: true, vigente: true, admin_permisos: "x" }];
    }) as any,
    tokenRevocar: (async (id: number, _a: IntelActor, cuenta?: number) => (pedidos.push(["revocar", id, cuenta]), id === 2)) as any,
  });
  try {
    const l = await misTokens.misTokensListar(ACTOR);
    assert.deepEqual(pedidos[0], ["listar", 7]);
    assert.deepEqual(Object.keys(l.tokens[0]).sort(), ["creado_en", "id", "nombre", "permite_escritura", "prefijo", "revocado_en", "ultimo_uso", "vigente"]);
    assert.equal((await misTokens.miTokenRevocar("2", ACTOR)).mensaje, "Token revocado.");
    assert.deepEqual(pedidos[1], ["revocar", 2, 7]);
    await falla(misTokens.miTokenRevocar("3", ACTOR), "no es tuyo", 404);
    await falla(misTokens.miTokenRevocar("abc", ACTOR), "Falta el token");
    assert.deepEqual(au.lista, [["revocar_token_mcp", "id 2 (propio)"]]);
    await falla(misTokens.misTokensListar({ ...ACTOR, id: null }), "tu cuenta", 401);
  } finally {
    restaurar();
  }
});

test("configuracion (Admin): revoca cualquier token; ya no crea tokens", async () => {
  const au = auditorias();
  const restaurar = mock(configuracion.dep, { auditar: au.auditar, tokenRevocar: (async (id: number) => id === 4) as any });
  try {
    const a = configuracion.seccion.acciones!;
    assert.equal(a.crear_token, undefined);
    assert.equal((await a.revocar_token(ctx({ id: 4 }))).mensaje, "Token revocado.");
    await falla(a.revocar_token(ctx({ id: 5 })), "ya estaba revocado");
  } finally {
    restaurar();
  }
});

test("configuracion: tokenPublico muestra la cuenta dueña y si sigue activa", () => {
  const t = configuracion.tokenPublico({ id: 3, nombre: "n", prefijo: "p", creado_por_admin_id: 7, admin_id: 7, admin_status: true, admin_usuario: "ana", admin_rol: "Editor", admin_permisos: "usuarios" });
  assert.equal(t.cuenta, "ana");
  assert.equal(t.cuenta_id, 7);
  assert.equal(t.cuenta_activa, true);
  assert.ok(!("admin_permisos" in t));
  const h = configuracion.tokenPublico({ id: 4, nombre: "v", prefijo: "p", creado_por_admin_id: 9, admin_id: null });
  assert.equal(h.cuenta_activa, false);
});

test("configuracion: la lista de tokens nunca incluye el hash", () => {
  const t = configuracion.tokenPublico({ id: "2", nombre: "n", hash: "f".repeat(64), prefijo: "u0i_abcdefgh", permite_escritura: true, creado_por: "ana" });
  assert.ok(!("hash" in t));
  assert.equal(t.permite_escritura, true);
  const i = configuracion.integracion("Google Analytics 4", "pend", "Falta X", 2);
  assert.ok(i.prompt?.startsWith("Necesito implementar una mejora en Underc0de: configurar la conexión"));
  assert.equal(configuracion.integracion("A", "ok", "d", 1).prompt, null);
});
