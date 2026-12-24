import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { comparable, fechaHoraMysql, normalizar } from "./legacyImporter.js";

describe("importación de Intelligence: normalización", () => {
  it("las fechas de MySQL son hora de Buenos Aires (-03:00)", () => {
    assert.equal(fechaHoraMysql("2026-11-01 13:07:03")?.toISOString(), "2026-11-01T16:07:03.000Z");
    assert.equal(fechaHoraMysql("0000-00-00 00:00:00"), null);
    assert.equal(fechaHoraMysql(""), null);
    assert.equal(fechaHoraMysql("basura"), null);
  });

  it("normaliza por tipo", () => {
    assert.equal(normalizar("12", "int"), 12);
    assert.equal(normalizar("x", "int"), null);
    assert.equal(normalizar("1", "bool"), true);
    assert.equal(normalizar(0, "bool"), false);
    assert.equal(normalizar("2026-12-01", "date"), "2026-12-01");
    assert.equal(normalizar("0000-00-00", "date"), null);
    assert.equal(normalizar(new Date(2026, 11, 1), "date"), "2026-12-01");
    assert.equal(normalizar(5, "text"), "5");
    assert.equal(normalizar(null, "text"), null);
  });

  it("compara valores de MySQL con los que devuelve Postgres", () => {
    assert.equal(comparable("0.1234", "num"), comparable(0.1234, "num"));
    assert.equal(comparable("2026-11-01 13:07:03", "ts"), comparable(new Date("2026-11-01T16:07:03Z"), "ts"));
    assert.equal(comparable(1, "bool"), comparable(true, "bool"));
    assert.notEqual(comparable(null, "text"), comparable("", "text"));
  });
});
