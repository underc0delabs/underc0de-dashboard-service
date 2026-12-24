import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { diffLineas } from "../core/diff.js";
import { IntelError } from "../core/errores.js";
import { phpJsonEncode, phpTrim } from "../core/phpJson.js";
import {
  cambioHuella,
  construirAccion,
  endpointFuente,
  huellaAprobable,
  huellaDeFuente,
  huellaFijo,
  indicesAplicadas,
  llamadaForo,
  mismaHuella,
  puedeAplicarse,
  validarNuevaAccion,
  type CambioAccion,
} from "./cambios.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

test("phpJsonEncode: igual que json_encode de PHP", () => {
  assert.equal(phpJsonEncode("a/b"), '"a\\/b"');
  assert.equal(phpJsonEncode("a/b", { unescapedSlashes: true }), '"a/b"');
  assert.equal(phpJsonEncode("ñ €"), '"\\u00f1 \\u20ac"');
  assert.equal(phpJsonEncode("ñ €", { unescapedUnicode: true }), '"ñ €"');
  assert.equal(phpJsonEncode("x\u2028y", { unescapedUnicode: true }), '"x\\u2028y"');
  assert.equal(phpJsonEncode("😀"), '"\\ud83d\\ude00"');
  assert.equal(phpJsonEncode('"\\\n\r\t\b\f\u0001\u007f'), '"\\"\\\\\\n\\r\\t\\b\\f\\u0001\u007f"');
  assert.equal(phpJsonEncode({ fijo: true }), '{"fijo":true}');
  assert.equal(phpJsonEncode({}), "[]");
  assert.equal(phpJsonEncode([1, null, false, "x", { a: [] }]), '[1,null,false,"x",{"a":[]}]');
  assert.equal(phpTrim("\u00a0 a \n"), "\u00a0 a");
});

const accTema: CambioAccion = {
  tipo: "editar_tema",
  objetivo: 12,
  etiqueta: "Guía / Linux",
  antes: { titulo: "Guía / Linux", cuerpo: "línea 1\nhttps://x.org/a" },
  despues: { titulo: "Guía de Linux", cuerpo: "línea 1\nhttps://x.org/a\u2028" },
  huella: "a".repeat(64),
  motivo: "Mejorar el título",
  id_msg: 99,
  url: "https://underc0de.org/foro/x/",
};

test("cambioHuella: sha256 del json_encode(JSON_UNESCAPED_UNICODE) de [tipo, objetivo, antes, despues, huella]", () => {
  const esperado =
    '[["editar_tema",12,{"titulo":"Guía \\/ Linux","cuerpo":"línea 1\\nhttps:\\/\\/x.org\\/a"},' +
    '{"titulo":"Guía de Linux","cuerpo":"línea 1\\nhttps:\\/\\/x.org\\/a\\u2028"},"' +
    "a".repeat(64) +
    '"]]';
  assert.equal(cambioHuella([accTema]), sha(esperado));
  // Los campos que no son parte de la huella (etiqueta, motivo, aplicada…) no la cambian.
  assert.equal(cambioHuella([{ ...accTema, motivo: "otro", aplicada: true, huella_despues: "z" }]), sha(esperado));
  assert.notEqual(cambioHuella([{ ...accTema, objetivo: 13 }]), sha(esperado));
  assert.equal(cambioHuella([]), sha("[]"));
});

test("huella de fijar_tema y de la fuente", () => {
  assert.equal(huellaFijo(true), sha('{"fijo":true}'));
  assert.equal(huellaFijo(false), sha('{"fijo":false}'));
  assert.equal(huellaDeFuente("fijar_tema", { fijo: 1, huella: "x" }), sha('{"fijo":true}'));
  assert.equal(huellaDeFuente("editar_tema", { fijo: 1, huella: "x" }), "x");
  assert.equal(endpointFuente("descripcion_foro"), "fuente_foro");
  assert.equal(endpointFuente("editar_tema"), "fuente_tema");
  assert.equal(endpointFuente("fijar_tema"), "fuente_tema");
});

const fuenteTema = { id_topic: 12, id_msg: 99, titulo: "Viejo título", cuerpo: "Cuerpo\nviejo", fijo: false, url: "https://u/t", huella: "h".repeat(64) };

test("construirAccion: editar_tema, descripcion_foro y fijar_tema como el PHP", () => {
  const a = construirAccion({ tipo: "editar_tema", objetivo_id: 12, cuerpo: "Nuevo\r\ncuerpo largo", motivo: "porque sí, motivo" }, fuenteTema);
  assert.deepEqual(Object.keys(a), ["tipo", "objetivo", "etiqueta", "antes", "despues", "huella", "motivo", "id_msg", "url"]);
  assert.deepEqual(a.antes, { titulo: "Viejo título", cuerpo: "Cuerpo\nviejo" });
  assert.deepEqual(a.despues, { titulo: "Viejo título", cuerpo: "Nuevo\ncuerpo largo" });
  assert.equal(a.huella, "h".repeat(64));
  assert.equal(a.etiqueta, "Viejo título");

  const d = construirAccion(
    { tipo: "descripcion_foro", objetivo_id: 3, descripcion: "  Nueva desc  ", motivo: "motivo suficiente" },
    { id_board: 3, nombre: "Hacking", descripcion: "Vieja", huella: "f".repeat(64) },
  );
  assert.deepEqual(d.despues, { descripcion: "Nueva desc" });
  assert.equal(d.etiqueta, "Hacking");
  assert.deepEqual(Object.keys(d), ["tipo", "objetivo", "etiqueta", "antes", "despues", "huella", "motivo"]);

  const f = construirAccion({ tipo: "fijar_tema", objetivo_id: 12, fijo: true, motivo: "motivo suficiente" }, fuenteTema);
  assert.deepEqual(f.antes, { fijo: false });
  assert.equal(f.huella, sha('{"fijo":false}'));
  assert.equal(f.url, "https://u/t");

  const err = (fn: () => unknown, msg: string) => assert.throws(fn, (e: unknown) => e instanceof IntelError && e.message === msg);
  err(() => construirAccion({ tipo: "editar_tema", objetivo_id: 12, motivo: "m" }, fuenteTema), "editar_tema necesita titulo y/o cuerpo.");
  err(() => construirAccion({ tipo: "descripcion_foro", objetivo_id: 3, motivo: "m" }, {}), "descripcion_foro necesita descripcion.");
  err(() => construirAccion({ tipo: "fijar_tema", objetivo_id: 3, motivo: "m" }, fuenteTema), "fijar_tema necesita fijo (true/false).");
  err(
    () => construirAccion({ tipo: "fijar_tema", objetivo_id: 12, fijo: false, motivo: "m" }, fuenteTema),
    "La acción no cambia nada respecto de lo que está publicado.",
  );
  err(
    () => construirAccion({ tipo: "editar_tema", objetivo_id: 12, titulo: "Viejo título", motivo: "m" }, fuenteTema),
    "La acción no cambia nada respecto de lo que está publicado.",
  );
});

test("validarNuevaAccion: estado, tope de 10 y una acción por tipo y objetivo", () => {
  const ok = { estado: "BORRADOR", acciones: [accTema] };
  validarNuevaAccion(ok, "fijar_tema", 12);
  validarNuevaAccion(ok, "editar_tema", 13);
  assert.throws(() => validarNuevaAccion(null, "editar_tema", 1), /La propuesta no existe o ya fue enviada\./);
  assert.throws(() => validarNuevaAccion({ ...ok, estado: "PROPUESTO" }, "editar_tema", 1), /ya fue enviada/);
  assert.throws(() => validarNuevaAccion(ok, "editar_tema", 12), /Ya hay una acción editar_tema para 12: juntá los cambios en una sola\./);
  const diez = Array.from({ length: 10 }, (_, i) => ({ ...accTema, objetivo: i + 100 }));
  assert.throws(() => validarNuevaAccion({ estado: "BORRADOR", acciones: diez }, "fijar_tema", 1), /Máximo 10 acciones por propuesta\./);
});

test("guardas de aprobar y aplicar: huella exacta y estado", () => {
  const h = cambioHuella([accTema]);
  const c = { estado: "APROBADO", acciones: [accTema], huella_propuesta: h };
  assert.equal(puedeAplicarse(c), true);
  assert.equal(puedeAplicarse(null), false);
  assert.equal(puedeAplicarse({ ...c, estado: "PROPUESTO" }), false);
  assert.equal(puedeAplicarse({ ...c, acciones: [{ ...accTema, despues: { titulo: "otro", cuerpo: "x" } }] }), false);
  assert.equal(huellaAprobable(c, h), true);
  assert.equal(huellaAprobable(c, "0".repeat(64)), false);
  assert.equal(huellaAprobable({ ...c, huella_propuesta: null }, h), false);
  assert.equal(mismaHuella("abc", "abc"), true);
  assert.equal(mismaHuella("abc", "abd"), false);
  assert.equal(mismaHuella("abc", "abcd"), false);
  assert.equal(mismaHuella(undefined, ""), true);
});

test("deshacer: solo las aplicadas; llamadas al MCP del foro por tipo", () => {
  assert.deepEqual(indicesAplicadas([{ ...accTema, aplicada: true }, accTema, { ...accTema, aplicada: true, revertida: false }]), [0, 2]);
  assert.deepEqual(llamadaForo(accTema, accTema.despues as any, 5, "cambio"), [
    "edit_post",
    { message_id: 99, subject: "Guía de Linux", body: "línea 1\nhttps://x.org/a\u2028", reason: "Underc0de Intelligence: cambio #5" },
  ]);
  assert.deepEqual(llamadaForo({ ...accTema, tipo: "descripcion_foro", objetivo: 3 }, { descripcion: "d" }, 5, "x"), [
    "update_board",
    { board_id: 3, description: "d" },
  ]);
  assert.deepEqual(llamadaForo({ ...accTema, tipo: "fijar_tema" }, { fijo: false }, 5, "se deshace el cambio"), [
    "set_topic_state",
    { topic_id: 12, sticky: false },
  ]);
});

test("diffLineas: LCS por líneas y tope de 250 000 celdas", () => {
  assert.deepEqual(diffLineas("a\nb\nc", "a\nx\nc"), [
    [" ", "a"],
    ["-", "b"],
    ["+", "x"],
    [" ", "c"],
  ]);
  assert.deepEqual(diffLineas("", ""), [[" ", ""]]);
  assert.deepEqual(diffLineas("a", "a\nb"), [
    [" ", "a"],
    ["+", "b"],
  ]);
  assert.deepEqual(diffLineas("x\na", "a"), [
    ["-", "x"],
    [" ", "a"],
  ]);
  const largo = Array.from({ length: 501 }, (_, i) => `l${i}`).join("\n");
  const r = diffLineas(largo, largo); // 501 × 501 > 250 000
  assert.equal(r.length, 1002);
  assert.deepEqual(r[0], ["-", "l0"]);
  assert.deepEqual(r[501], ["+", "l0"]);
  const justo = Array.from({ length: 500 }, (_, i) => `l${i}`).join("\n");
  assert.ok(diffLineas(justo, justo).every(([t]) => t === " "));
});
