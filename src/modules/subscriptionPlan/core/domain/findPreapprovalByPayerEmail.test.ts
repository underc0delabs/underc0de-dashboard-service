import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findPreapprovalByPayerEmail } from "./findPreapprovalByPayerEmail.js";

const sub = (id: string, email: string, status: string, date: string) =>
  ({ id, payer_email: email, status, date_created: date }) as any;

describe("findPreapprovalByPayerEmail", () => {
  it("devuelve la authorized más reciente que se puede reclamar", async () => {
    const res = await findPreapprovalByPayerEmail(
      [
        sub("a", "Pago@mp.com", "authorized", "2026-01-01"),
        sub("b", "pago@mp.com", "authorized", "2026-03-01"),
      ],
      "pago@mp.com",
      async () => true
    );
    assert.deepEqual(res, { kind: "found", preapprovalId: "b" });
  });

  it("salta las que no se pueden reclamar y prueba la siguiente", async () => {
    const res = await findPreapprovalByPayerEmail(
      [
        sub("a", "pago@mp.com", "authorized", "2026-01-01"),
        sub("b", "pago@mp.com", "authorized", "2026-03-01"),
      ],
      "pago@mp.com",
      async (id) => id === "a"
    );
    assert.deepEqual(res, { kind: "found", preapprovalId: "a" });
  });

  it("no existe, no activa y de otro dan el mismo resultado (sin oráculo)", async () => {
    const none = await findPreapprovalByPayerEmail([], "x@mp.com", async () => true);
    const inactive = await findPreapprovalByPayerEmail(
      [sub("a", "x@mp.com", "cancelled", "2026-01-01")],
      "x@mp.com",
      async () => true
    );
    const foreign = await findPreapprovalByPayerEmail(
      [sub("a", "x@mp.com", "authorized", "2026-01-01")],
      "x@mp.com",
      async () => false
    );
    assert.deepEqual(none, { kind: "not_found" });
    assert.deepEqual(inactive, none);
    assert.deepEqual(foreign, none);
  });

  it("no consulta candidatos que no están authorized", async () => {
    const asked: string[] = [];
    await findPreapprovalByPayerEmail(
      [sub("a", "x@mp.com", "pending", "2026-01-01")],
      "x@mp.com",
      async (id) => {
        asked.push(id);
        return true;
      }
    );
    assert.deepEqual(asked, []);
  });

  it("email vacío no encuentra nada", async () => {
    const res = await findPreapprovalByPayerEmail(
      [sub("a", "", "authorized", "2026-01-01")],
      "  ",
      async () => true
    );
    assert.deepEqual(res, { kind: "not_found" });
  });
});
