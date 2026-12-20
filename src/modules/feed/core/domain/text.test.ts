import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeLike,
  extractFirstUrl,
  extractHashtags,
  extractMentionCandidates,
  normalizeTag,
  resolveMentions,
  sanitizeUserText,
} from "./text.js";

const bad = (fn: () => unknown) => assert.throws(fn, (e: any) => e.code === "UC-FEED-001" && e.status === 400);

test("sanitizeUserText recorta, normaliza saltos y respeta los límites en code points", () => {
  assert.equal(sanitizeUserText("  hola\r\nmundo  ", { min: 1, max: 10, field: "x" }), "hola\nmundo");
  assert.equal(sanitizeUserText(undefined, { min: 0, max: 10, field: "x" }), "");
  // 😀 son 2 unidades UTF-16 pero 1 carácter.
  assert.equal(sanitizeUserText("😀".repeat(10), { min: 1, max: 10, field: "x" }), "😀".repeat(10));
  bad(() => sanitizeUserText("a".repeat(11), { min: 1, max: 10, field: "x" }));
  bad(() => sanitizeUserText("   ", { min: 1, max: 10, field: "x" }));
  bad(() => sanitizeUserText(42, { min: 0, max: 10, field: "x" }));
});

test("sanitizeUserText rechaza caracteres de control (salvo \\n) y de dirección", () => {
  for (const s of ["a\u0000b", "a\tb", "a\u0007", "a\u007fb", "a\u0085b", "evil\u202Etxt.exe", "a\u2066b"]) {
    bad(() => sanitizeUserText(s, { min: 0, max: 100, field: "x" }));
  }
  assert.equal(sanitizeUserText("a\nb", { min: 0, max: 100, field: "x" }), "a\nb");
});

test("hashtags: minúsculas, sin #, únicos, ignorando los de URLs y los de más de 50", () => {
  assert.deepEqual(extractHashtags("Hola #Hacking y #hacking, #ñandú_2 #123"), ["hacking", "ñandú_2", "123"]);
  assert.deepEqual(extractHashtags("ver https://x.com/a#frag y foo#bar &#39;"), []);
  assert.deepEqual(extractHashtags(`#${"a".repeat(51)} #ok`), ["ok"]);
  assert.deepEqual(extractHashtags("#"), []);
  assert.equal(normalizeTag("#CTF"), "ctf");
  assert.equal(normalizeTag("a b"), null);
  assert.equal(normalizeTag("x".repeat(51)), null);
  assert.equal(normalizeTag(["a"]), null);
});

test("menciones: candidatos únicos, hasta 10, sin emails ni URLs", () => {
  assert.deepEqual(extractMentionCandidates("hola @Carbunco y @carbunco"), [["carbunco"]]);
  assert.deepEqual(extractMentionCandidates("mail a pepe@underc0de.org"), []);
  assert.deepEqual(extractMentionCandidates("ver https://x.com/@pepe"), []);
  assert.deepEqual(extractMentionCandidates("gracias @juan."), [["juan.", "juan"]]);
  const many = Array.from({ length: 15 }, (_, i) => `@user${i}`).join(" ");
  assert.equal(extractMentionCandidates(many).length, 10);
});

test("resolveMentions: gana la forma más larga, excluye a uno mismo y no repite", () => {
  const users = new Map([
    ["juan", { userId: 2, username: "Juan" }],
    ["yo", { userId: 1, username: "yo" }],
    ["j.p", { userId: 3, username: "j.p" }],
  ]);
  assert.deepEqual(resolveMentions([["juan.", "juan"], ["yo"], ["juan"], ["j.p"]], users, 1), [
    { userId: 2, username: "Juan" },
    { userId: 3, username: "j.p" },
  ]);
});

test("extractFirstUrl: el primer link http(s) sin la puntuación final", () => {
  assert.equal(extractFirstUrl("mirá https://underc0de.org/foro. y http://b.com"), "https://underc0de.org/foro");
  assert.equal(extractFirstUrl("(ver https://es.wikipedia.org/wiki/A_(b))"), "https://es.wikipedia.org/wiki/A_(b)");
  assert.equal(extractFirstUrl("javascript:alert(1) ftp://x"), null);
  assert.equal(extractFirstUrl("sin links"), null);
});

test("escapeLike escapa los comodines", () => {
  assert.equal(escapeLike("a_b%c\\"), "a\\_b\\%c\\\\");
});

test("mentionHandle: sin espacios en los bordes y los internos como _", async () => {
  const { mentionHandle } = await import("./text.js");
  assert.equal(mentionHandle("Enzo aosa"), "Enzo_aosa");
  assert.equal(mentionHandle(" ultara "), "ultara");
  assert.equal(mentionHandle("Germán  Diaz"), "Germán_Diaz");
  assert.equal(mentionHandle("ANTRAX"), "ANTRAX");
});
