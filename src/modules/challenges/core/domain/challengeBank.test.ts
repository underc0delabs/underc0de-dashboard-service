import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { prepareBank } from "./challengeBank.js";
import { flagMatches } from "./flag.js";

const SECRET = "k".repeat(40);
const valid = (over: Record<string, unknown> = {}) => ({
  slug: "reto-uno",
  title: "Reto",
  statement: "Decodificá esto",
  category: "encoding",
  difficulty: "easy",
  hint: "pista",
  explanation: "explicación",
  flag: "UC{abc_123}",
  ...over,
});

test("prepareBank: guarda solo el HMAC y el orden de rotación", () => {
  const [c] = prepareBank([valid()], SECRET);
  assert.match(c.flagHash, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(c).includes("abc_123"), false);
  assert.equal(c.rotationOrder, 1);
  assert.equal(flagMatches(SECRET, c.flagHash, "UC{abc_123}"), true);
});

test("prepareBank: rechaza flags mal formados, duplicados y datos inválidos", () => {
  assert.throws(() => prepareBank([valid({ flag: "abc" })], SECRET), /flag inválido/);
  assert.throws(() => prepareBank([valid(), valid({ slug: "otro" })], SECRET), /flag repetido/);
  assert.throws(() => prepareBank([valid(), valid({ flag: "UC{x}" })], SECRET), /slug repetido/);
  assert.throws(() => prepareBank([valid({ category: "malware" })], SECRET), /categoría/);
  assert.throws(() => prepareBank([valid({ difficulty: "x" })], SECRET), /dificultad/);
  assert.throws(() => prepareBank({}, SECRET), /array/);
});

test("prepareBank: el mensaje de error nunca incluye el flag", () => {
  try {
    prepareBank([valid({ statement: "el flag es UC{abc_123}" })], SECRET);
    assert.fail("debió fallar");
  } catch (error) {
    assert.match(String(error), /enunciado contiene el flag/);
    assert.equal(String(error).includes("abc_123"), false);
  }
});

test("prepareBank: answerInStatement permite la respuesta en el enunciado, nunca en la pista", () => {
  assert.equal(prepareBank([valid({ statement: "log: abc_123", answerInStatement: true })], SECRET).length, 1);
  assert.throws(
    () => prepareBank([valid({ hint: "es abc_123", answerInStatement: true })], SECRET),
    /pista contiene el flag/,
  );
});

test("el JSON de ejemplo del repo es válido y no trae flags reales", () => {
  const raw = JSON.parse(readFileSync(new URL("../../../../../scripts/challenges.example.json", import.meta.url), "utf8"));
  const bank = prepareBank(raw.challenges, SECRET);
  assert.equal(bank.length, 2);
  assert.ok(bank.every((c) => c.slug.startsWith("ejemplo-")));
});
