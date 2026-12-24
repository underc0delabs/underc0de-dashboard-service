import assert from "node:assert/strict";
import test from "node:test";
import {
  argumentoTarea,
  comandoClaudeCode,
  confirmado,
  datosGuardarBorrador,
  decidirEstadoBorrador,
  fallo,
  huellaDe,
  idObligatorio,
  promptFallo,
  promptOportunidad,
  promptRecomendacion,
  ultimasLineas,
  URL_MCP,
  validarNombreToken,
  validarRecEstado,
} from "./flujos.js";

const rechaza = (fn: () => unknown, fragmento: string, status = 400) =>
  assert.throws(fn, (e: any) => {
    assert.equal(e.status, status);
    assert.ok(e.message.includes(fragmento), `"${e.message}" incluye "${fragmento}"`);
    return true;
  });

test("idObligatorio / confirmado / huellaDe", () => {
  assert.equal(idObligatorio("12"), 12);
  assert.equal(idObligatorio(7), 7);
  rechaza(() => idObligatorio("0"), "Falta el id");
  rechaza(() => idObligatorio("1;DROP"), "Falta el id");
  rechaza(() => idObligatorio(undefined, "Falta la recomendación."), "recomendación");
  for (const v of [true, 1, "1", "on", "true"]) assert.equal(confirmado(v), true);
  for (const v of [false, 0, "0", "", undefined, null, "si"]) assert.equal(confirmado(v), false);
  const h = "a".repeat(64);
  assert.equal(huellaDe(h), h);
  assert.equal(huellaDe("A".repeat(64)), "");
  assert.equal(huellaDe("a".repeat(63)), "");
  assert.equal(huellaDe(123), "");
});

test("fallo: 409 si el registro cambió mientras tanto, 400 en el resto", () => {
  assert.equal(fallo("La propuesta cambió mientras la revisabas.").status, 409);
  assert.equal(fallo("Otra persona o agente modificó el borrador; recargá y volvé a intentar.").status, 409);
  assert.equal(fallo("Indicá el motivo del rechazo.").status, 400);
});

test("rec_estado: estado de lista cerrada, fecha y confianza válidas, largos de columna", () => {
  rechaza(() => validarRecEstado({ nuevo: "APPROVED" }), "Falta la recomendación");
  rechaza(() => validarRecEstado({ id: 1, nuevo: "BORRADO" }), "Estado inválido");
  rechaza(() => validarRecEstado({ id: 1, nuevo: ["APPROVED"] }), "Estado inválido");
  rechaza(() => validarRecEstado({ id: 1, nuevo: "IMPLEMENTED", fecha_implementacion: "2026-02-30" }), "fecha de implementación");
  rechaza(() => validarRecEstado({ id: 1, nuevo: "MEASURED", confianza_resultado: "total" }), "Confianza inválida");
  rechaza(() => validarRecEstado({ id: 1, nuevo: "MEASURED", variacion: "x".repeat(61) }), "60");
  const ok = validarRecEstado({
    id: "5",
    nuevo: "IMPLEMENTED",
    fecha_implementacion: " 2026-12-24 ",
    metrica_inicial: "  CTR 1,2% ",
    objetivo: 3, // no es texto: se ignora
    estado: "MEASURED", // campo desconocido: se ignora
    resultado: "",
  });
  assert.deepEqual(ok, {
    id: 5,
    nuevo: "IMPLEMENTED",
    extra: { fecha_implementacion: "2026-12-24", metrica_inicial: "CTR 1,2%", resultado: "" },
  });
});

test("estudio guardar: solo campos conocidos; board_id numérico o se omite", () => {
  assert.deepEqual(datosGuardarBorrador(3, { titulo: "T", contenido: "C", fuentes: "F", board_id: "12", estado: "APPROVED", version: 9 }), {
    id: 3,
    titulo: "T",
    contenido: "C",
    fuentes: "F",
    board_id: 12,
  });
  assert.deepEqual(datosGuardarBorrador(3, { board_id: "" }), { id: 3 });
  assert.deepEqual(datosGuardarBorrador(3, { board_id: "1 OR 1=1", titulo: 5 }), { id: 3 });
});

const BORR = { estado: "READY_FOR_APPROVAL", version: 4, board_id: 10, titulo: "Un título largo", contenido: "x".repeat(200) };
const AHORA = new Date("2026-12-24T12:00:00Z");

test("estudio estado: estados válidos y nunca PUBLISHING/PUBLISHED a mano", () => {
  rechaza(() => decidirEstadoBorrador(BORR, { nuevo: "PUBLISHED" }, "ana"), "Estado inválido");
  rechaza(() => decidirEstadoBorrador(BORR, { nuevo: "PUBLISHING" }, "ana"), "Estado inválido");
  rechaza(() => decidirEstadoBorrador(BORR, { nuevo: "x" }, "ana"), "Estado inválido");
  rechaza(() => decidirEstadoBorrador(BORR, { nuevo: "REJECTED", detalle: "  " }, "ana"), "motivo del rechazo");
  assert.deepEqual(decidirEstadoBorrador(BORR, { nuevo: "REJECTED", detalle: " flojo " }, "ana"), { nuevo: "REJECTED", detalle: "flojo", extra: {} });
});

test("estudio estado APPROVED: foro, contenido, versión exacta y confirmación", () => {
  rechaza(() => decidirEstadoBorrador({ ...BORR, board_id: null }, { nuevo: "APPROVED", version: 4, confirmo: true }, "ana"), "Elegí el foro");
  rechaza(() => decidirEstadoBorrador({ ...BORR, contenido: "corto" }, { nuevo: "APPROVED", version: 4, confirmo: true }, "ana"), "incompleto");
  rechaza(() => decidirEstadoBorrador(BORR, { nuevo: "APPROVED", version: 3, confirmo: true }, "ana"), "cambió mientras", 409);
  rechaza(() => decidirEstadoBorrador(BORR, { nuevo: "APPROVED", confirmo: true }, "ana"), "cambió mientras", 409);
  rechaza(() => decidirEstadoBorrador(BORR, { nuevo: "APPROVED", version: "4" }, "ana"), "Confirmá");
  const d = decidirEstadoBorrador(BORR, { nuevo: "APPROVED", version: "4", confirmo: "1", detalle: "ignorado" }, "ana", AHORA, () => "k".repeat(32));
  assert.deepEqual(d, {
    nuevo: "APPROVED",
    detalle: "aprobada la versión 4",
    extra: { aprobado_por: "ana", aprobado_en: AHORA, version_aprobada: 4, clave_publicacion: "k".repeat(32), error: null },
  });
  // la clave por defecto es aleatoria de 32 hex
  const d2 = decidirEstadoBorrador(BORR, { nuevo: "APPROVED", version: 4, confirmo: true }, "ana");
  assert.match(String(d2.extra.clave_publicacion), /^[0-9a-f]{32}$/);
});

test("tokens: nombre validado y comando de Claude Code con la URL nueva", () => {
  rechaza(() => validarNombreToken("ab"), "entre 3 y 40");
  rechaza(() => validarNombreToken("-abc"), "entre 3 y 40");
  rechaza(() => validarNombreToken("a b c"), "entre 3 y 40");
  rechaza(() => validarNombreToken("a".repeat(41)), "entre 3 y 40");
  rechaza(() => validarNombreToken(["claude"]), "entre 3 y 40");
  assert.equal(validarNombreToken("  claude-code.1_x "), "claude-code.1_x");
  assert.equal(URL_MCP, "https://api.underc0de.net/api/v1/gestion/intel/mcp");
  assert.equal(
    comandoClaudeCode("u0i_abc"),
    'claude mcp add --transport http underc0de-intel https://api.underc0de.net/api/v1/gestion/intel/mcp --header "X-Intel-Token: u0i_abc"',
  );
});

test("agentes: argumento como texto, largo acotado", () => {
  assert.equal(argumentoTarea(" 2 "), "2");
  assert.equal(argumentoTarea(3), "3");
  assert.equal(argumentoTarea(undefined), "");
  assert.equal(argumentoTarea({ a: 1 }), "");
  rechaza(() => argumentoTarea("x".repeat(201)), "demasiado largo");
  assert.equal(ultimasLineas("1\n2\n3\n4", 2), "3\n4");
  assert.equal(ultimasLineas(null), "");
});

test("pedidos para Claude: estructura, secciones vacías omitidas y cierre de seguridad", () => {
  const p = promptRecomendacion({ id: 9, titulo: "Mejorar títulos", problema: "P", evidencia: "E", accion: "A", impacto: "", prioridad: 80, esfuerzo: "bajo", confianza: "alta", agente: "seo-analyst" });
  assert.ok(p.startsWith("Necesito implementar una mejora en Underc0de: Mejorar títulos\n\nContexto: Underc0de"));
  assert.ok(p.includes("Problema:\nP\n\nEvidencia (datos reales):\nE\n\nQué proponen hacer:\nA\n\n"));
  assert.ok(!p.includes("Impacto esperado:"));
  assert.ok(p.includes("Recomendación #9 · prioridad 80/100 · esfuerzo bajo · confianza alta · detectada por seo-analyst"));
  assert.ok(p.endsWith("No hagas cambios en producción sin mostrarme antes exactamente qué vas a ejecutar, y no borres datos."));
  const f = promptFallo("Publicar X", "timeout", [["Extra", "dato"]]);
  assert.ok(f.startsWith("Necesito resolver un error en Underc0de: Publicar X"));
  assert.ok(f.includes("Dónde ocurre:\nPublicar X\n\nMensaje de error:\ntimeout\n\nExtra:\ndato\n\nQué necesito:\n1. La causa más probable"));
  const o = promptOportunidad({ titulo: "Nmap", evidencia: "GSC", justificacion: "J", palabra_clave: "nmap", intencion: "informacional", secundarias: "", competencia: null, relacionado: null });
  assert.ok(o.includes('publicar un artículo sobre "Nmap" en el foro'));
  assert.ok(o.includes("Palabra clave principal:\nnmap (intención informacional)"));
  assert.ok(!o.includes("Competencia:"));
});
