import assert from "node:assert/strict";
import test from "node:test";
import { formatWinnerDisplayName, toRaffleWinner } from "./raffleWinnerDisplayName.js";

test("formatWinnerDisplayName uses name, lastname and username", () => {
  assert.equal(
    formatWinnerDisplayName({
      name: "Juan",
      lastname: "Pérez",
      username: "juanp",
    }),
    "Juan Pérez (juanp)",
  );
});

test("formatWinnerDisplayName omits empty lastname", () => {
  assert.equal(
    formatWinnerDisplayName({
      name: "Juan",
      lastname: "",
      username: "juanp",
    }),
    "Juan (juanp)",
  );
});

test("formatWinnerDisplayName falls back to username only", () => {
  assert.equal(
    formatWinnerDisplayName({
      name: "",
      lastname: null,
      username: "juanp",
    }),
    "juanp",
  );
});

test("formatWinnerDisplayName falls back to Participante", () => {
  assert.equal(formatWinnerDisplayName({}), "Participante");
});

test("toRaffleWinner: id de Users, username, nombre y avatar; nunca email, teléfono ni DNI", () => {
  const winner = toRaffleWinner({
    id: 12,
    name: "Juan",
    lastname: "Pérez",
    username: "juanp",
    avatar: null,
    status: true,
    email: "juan@x.com",
    phone: "1155555555",
    idNumber: "30111222",
  } as any);
  assert.deepEqual(winner, { userId: 12, username: "juanp", displayName: "Juan Pérez", avatar: null });
  assert.ok(!JSON.stringify(winner).match(/juan@x|1155|30111/));
});

test("toRaffleWinner: sin nombre usa el username; avatar como URL pública", () => {
  const w = toRaffleWinner({ id: 3, name: "", lastname: null, username: "ana", avatar: "uploads/avatars/a.png", status: true });
  assert.equal(w?.displayName, "ana");
  assert.match(w?.avatar ?? "", /\/uploads\/avatars\/a\.png$/);
});

test("toRaffleWinner: null si la cuenta no existe o está desactivada", () => {
  assert.equal(toRaffleWinner(null), null);
  assert.equal(toRaffleWinner({ id: 3, username: "ana", status: false }), null);
  assert.equal(toRaffleWinner({ username: "ana", status: true }), null);
});
