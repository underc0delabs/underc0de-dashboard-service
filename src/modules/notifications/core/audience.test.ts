import test from "node:test";
import assert from "node:assert/strict";
import { audienceFromLegacy, parseAudience } from "./audience.js";

test("parseAudience: all, pro y free", () => {
  assert.deepEqual(parseAudience("all"), { kind: "all" });
  assert.deepEqual(parseAudience("pro"), { kind: "pro" });
  assert.deepEqual(parseAudience("free"), { kind: "free" });
});

test("parseAudience: userIds sin repetir y acepta strings numéricos", () => {
  assert.deepEqual(parseAudience({ userIds: [3, "4", 3] }), { kind: "users", userIds: [3, 4] });
});

test("parseAudience: rechaza audiencias inválidas con UC-NTF-003", () => {
  for (const bad of [undefined, "todos", "", { userIds: [] }, { userIds: [0] }, { userIds: ["x"] }, [1, 2], 5]) {
    assert.throws(() => parseAudience(bad), (e: any) => e.code === "UC-NTF-003" && e.status === 400);
  }
});

test("audienceFromLegacy: mapea las audiencias del panel viejo", () => {
  assert.deepEqual(audienceFromLegacy("todos"), { kind: "all" });
  assert.deepEqual(audienceFromLegacy("usersPro"), { kind: "pro" });
  assert.deepEqual(audienceFromLegacy("normalUsers"), { kind: "free" });
  assert.deepEqual(audienceFromLegacy("usuarioEspecifico", "12"), { kind: "users", userIds: [12] });
});
