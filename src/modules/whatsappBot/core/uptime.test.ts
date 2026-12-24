import { test } from "node:test";
import assert from "node:assert/strict";
import { uptimePct, connectedMs, MAX_GAP_MS } from "./uptime.js";

const MIN = 60_000;

test("todo conectado con reportes cada 5 min da 100%", () => {
  const s = Array.from({ length: 13 }, (_, i) => ({ t: i * 5 * MIN, connected: true }));
  assert.equal(uptimePct(s, 0, 60 * MIN), 100);
});

test("medio tiempo desconectado da 50%", () => {
  const s = [
    { t: 0, connected: true },
    { t: 5 * MIN, connected: true },
    { t: 10 * MIN, connected: false },
    { t: 15 * MIN, connected: false },
  ];
  assert.equal(uptimePct(s, 0, 20 * MIN), 50);
});

test("un hueco sin reportes cuenta como caído", () => {
  const s = [{ t: 0, connected: true }, { t: 60 * MIN, connected: true }];
  const { up } = connectedMs(s, 0, 65 * MIN);
  assert.equal(up, MAX_GAP_MS + 5 * MIN);
});

test("sin reportes no hay dato", () => {
  assert.equal(uptimePct([], 0, 60 * MIN), null);
});

test("antes del primer reporte no cuenta", () => {
  const s = [{ t: 30 * MIN, connected: true }, { t: 35 * MIN, connected: true }];
  assert.equal(uptimePct(s, 0, 40 * MIN), 100);
});
