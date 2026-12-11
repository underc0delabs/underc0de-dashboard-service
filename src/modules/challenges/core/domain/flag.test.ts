import assert from "node:assert/strict";
import test from "node:test";
import { FLAG_MAX_LENGTH, flagMatches, hashFlag, normalizeFlag, readFlagSecret } from "./flag.js";

const SECRET = "s".repeat(40);
const stored = (flag: string, caseInsensitive = false) =>
  hashFlag(SECRET, normalizeFlag(flag, { caseInsensitive })!);

test("normalizeFlag: trim y prefijo UC{ sin importar mayúsculas", () => {
  assert.equal(normalizeFlag("  UC{Hola_Mundo}  "), "UC{Hola_Mundo}");
  assert.equal(normalizeFlag("uc{Hola_Mundo}"), "UC{Hola_Mundo}");
  assert.equal(normalizeFlag("Uc{Hola_Mundo}\n"), "UC{Hola_Mundo}");
});

test("normalizeFlag: el contenido se respeta tal cual salvo caseInsensitive", () => {
  assert.equal(normalizeFlag("UC{AbC}"), "UC{AbC}");
  assert.equal(normalizeFlag("UC{AbC}", { caseInsensitive: true }), "UC{abc}");
});

test("normalizeFlag: si escribe solo el contenido, se envuelve", () => {
  assert.equal(normalizeFlag("hola_mundo"), "UC{hola_mundo}");
});

test("normalizeFlag: rechaza vacío, sin cerrar, contenido vacío, no-string y demasiado largo", () => {
  assert.equal(normalizeFlag(""), null);
  assert.equal(normalizeFlag("   "), null);
  assert.equal(normalizeFlag("UC{abc"), null);
  assert.equal(normalizeFlag("UC{}"), null);
  assert.equal(normalizeFlag("FLAG{abc}"), null);
  assert.equal(normalizeFlag(123), null);
  assert.equal(normalizeFlag(null), null);
  assert.equal(normalizeFlag(`UC{${"a".repeat(FLAG_MAX_LENGTH)}}`), null);
});

test("normalizeFlag: Unicode NFC (acento compuesto o descompuesto da lo mismo)", () => {
  assert.equal(normalizeFlag("UC{canci\u00f3n}"), normalizeFlag("UC{cancio\u0301n}"));
});

test("flagMatches: acepta variantes normalizadas y rechaza el resto", () => {
  const hash = stored("UC{Pulpo_42}");
  assert.equal(flagMatches(SECRET, hash, "UC{Pulpo_42}"), true);
  assert.equal(flagMatches(SECRET, hash, " uc{Pulpo_42} "), true);
  assert.equal(flagMatches(SECRET, hash, "Pulpo_42"), true);
  assert.equal(flagMatches(SECRET, hash, "UC{pulpo_42}"), false);
  assert.equal(flagMatches(SECRET, hash, "UC{Pulpo_43}"), false);
  assert.equal(flagMatches(SECRET, hash, ""), false);
  assert.equal(flagMatches(SECRET, hash, undefined), false);
});

test("flagMatches: caseInsensitive acepta cualquier combinación de mayúsculas", () => {
  const hash = stored("UC{Pulpo}", true);
  assert.equal(flagMatches(SECRET, hash, "UC{PULPO}", { caseInsensitive: true }), true);
  assert.equal(flagMatches(SECRET, hash, "uc{pulpo}", { caseInsensitive: true }), true);
});

test("flagMatches: otro secreto o hash corrupto nunca coincide", () => {
  const hash = stored("UC{x1}");
  assert.equal(flagMatches("o".repeat(40), hash, "UC{x1}"), false);
  assert.equal(flagMatches(SECRET, "no-es-hex", "UC{x1}"), false);
  assert.equal(flagMatches(SECRET, "", "UC{x1}"), false);
});

test("hashFlag: HMAC-SHA256 en hex, nunca el flag en claro", () => {
  const hash = stored("UC{secreto}");
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.ok(!hash.includes("secreto"));
});

test("readFlagSecret: exige al menos 32 caracteres", () => {
  assert.equal(readFlagSecret({ CHALLENGE_FLAG_SECRET: "corto" } as any), null);
  assert.equal(readFlagSecret({} as any), null);
  assert.equal(readFlagSecret({ CHALLENGE_FLAG_SECRET: SECRET } as any), SECRET);
});
