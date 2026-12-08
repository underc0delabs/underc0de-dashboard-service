import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeName, parseGroups, planProGroupSync, type ForumMemberGroups } from "./proGroupSync.js";

const G = 36;
const m = (idMember: number, memberName: string, idGroup = 0, additionalGroups = ""): ForumMemberGroups => ({
  idMember,
  memberName,
  idGroup,
  additionalGroups,
});

test("normalizeName ignora espacios al borde, mayúsculas y tildes", () => {
  assert.equal(normalizeName("  Cira Noemí Marcos "), "cira noemi marcos");
  assert.equal(normalizeName(null), "");
});

test("parseGroups descarta basura y ceros", () => {
  assert.deepEqual(parseGroups("4, 36,,x,0"), [4, 36]);
  assert.deepEqual(parseGroups(""), []);
});

test("agrega como grupo adicional sin tocar el principal", () => {
  const plan = planProGroupSync([{ id: 1, username: "Ana" }], [m(10, "ana", 9, "4")], [], G);
  assert.equal(plan.add.length, 1);
  assert.deepEqual(plan.add[0].after, { idGroup: 9, additionalGroups: "4,36" });
  assert.equal(plan.remove.length, 0);
});

test("no duplica a quien ya está (principal o adicional)", () => {
  const plan = planProGroupSync(
    [{ id: 1, username: "a" }, { id: 2, username: "b" }],
    [m(1, "a", G), m(2, "b", 0, "36")],
    [m(1, "a", G), m(2, "b", 0, "36")],
    G,
  );
  assert.equal(plan.add.length, 0);
  assert.equal(plan.remove.length, 0);
  assert.equal(plan.alreadyInGroup, 2);
});

test("quita a quien ya no es PRO: principal pasa a Miembro, adicional se saca", () => {
  const plan = planProGroupSync([], [], [m(1, "x", G, "4"), m(2, "y", 2, "36,7")], G);
  assert.equal(plan.remove.length, 2);
  assert.deepEqual(plan.remove[0].after, { idGroup: 0, additionalGroups: "4" });
  assert.deepEqual(plan.remove[1].after, { idGroup: 2, additionalGroups: "7" });
});

test("empareja ignorando tildes y espacios", () => {
  const plan = planProGroupSync([{ id: 5, username: " Cira Noemí Marcos" }], [m(3, "Cira Noemi Marcos", 0, "36")], [m(3, "Cira Noemi Marcos", 0, "36")], G);
  assert.equal(plan.remove.length, 0);
  assert.equal(plan.alreadyInGroup, 1);
});

test("nombre que coincide con dos cuentas: no se agrega ni se quita nada", () => {
  const plan = planProGroupSync([{ id: 1, username: "jose" }], [m(1, "José"), m(2, "Jose", G)], [m(2, "Jose", G)], G);
  assert.equal(plan.add.length, 0);
  assert.equal(plan.remove.length, 0);
  assert.equal(plan.ambiguous.length, 1);
});

test("PRO sin cuenta en el foro queda informado (nunca se busca por email)", () => {
  const plan = planProGroupSync([{ id: 1, username: "fantasma" }], [], [], G);
  assert.equal(plan.unmatched.length, 1);
  assert.equal(plan.add.length, 0);
});

test("rechaza un id de grupo inválido", () => {
  assert.throws(() => planProGroupSync([], [], [], 0));
});
