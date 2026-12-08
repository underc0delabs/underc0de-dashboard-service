import test from "node:test";
import assert from "node:assert/strict";
import { parsePagination, parseSendInput } from "./inboxActions.js";

test("parsePagination: page desde 0 y page_count acotado", () => {
  assert.deepEqual(parsePagination({}), { page: 0, limit: 20, offset: 0 });
  assert.deepEqual(parsePagination({ page: "2", page_count: "10" }), { page: 2, limit: 10, offset: 20 });
  assert.deepEqual(parsePagination({ page: "-1", page_count: "1000" }), { page: 0, limit: 100, offset: 0 });
  assert.deepEqual(parsePagination({ page: "abc", page_count: "0" }), { page: 0, limit: 20, offset: 0 });
});

test("parseSendInput: generic por defecto y audiencia validada", () => {
  const input = parseSendInput({ title: " Hola ", body: "Texto", audience: "all" });
  assert.equal(input.type, "generic");
  assert.equal(input.title, "Hola");
  assert.equal(input.targetId, null);
  assert.deepEqual(input.audience, { kind: "all" });
});

test("parseSendInput: un tipo con destino exige targetId", () => {
  assert.throws(
    () => parseSendInput({ title: "a", body: "b", type: "raffle_new", audience: "all" }),
    (e: any) => e.code === "UC-NTF-002",
  );
  const ok = parseSendInput({ title: "a", body: "b", type: "raffle_new", targetId: 5, audience: { userIds: [1] } });
  assert.equal(ok.targetId, "5");
});

test("parseSendInput: rechaza título/cuerpo vacíos, tipo desconocido y audiencia inválida", () => {
  assert.throws(() => parseSendInput({ body: "b", audience: "all" }), (e: any) => e.code === "UC-NTF-002");
  assert.throws(() => parseSendInput({ title: "a", audience: "all" }), (e: any) => e.code === "UC-NTF-002");
  assert.throws(
    () => parseSendInput({ title: "a", body: "b", type: "spam", audience: "all" }),
    (e: any) => e.code === "UC-NTF-002",
  );
  assert.throws(() => parseSendInput({ title: "a", body: "b", audience: "todos" }), (e: any) => e.code === "UC-NTF-003");
});
