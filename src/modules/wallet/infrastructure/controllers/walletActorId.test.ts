import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getActorId } from "./WalletControllers.js";

const req = (auth: unknown) => ({ auth }) as any;
const rejectsWith = (auth: unknown, code: string, status: number) =>
  assert.throws(
    () => getActorId(req(auth)),
    (e: any) => e.code === code && e.status === status,
  );

describe("Wallet: id de quien llama (GET /users/me/wallet/google y demás)", () => {
  it("usuario de la app: devuelve su id numérico", () => {
    assert.equal(getActorId(req({ id: 4219 })), 4219);
    assert.equal(getActorId(req({ id: "4219" })), 4219);
  });

  it("token del panel: 403 UC-WAL-006, no consulta Users con un id de AdminUsers", () => {
    rejectsWith({ id: 3, isDashboardUser: true }, "UC-WAL-006", 403);
  });

  it("sin cuenta de la app o id inválido: 404 UC-USR-001 en vez de 500 (id NaN en Postgres)", () => {
    rejectsWith(undefined, "UC-USR-001", 404);
    rejectsWith({}, "UC-USR-001", 404);
    rejectsWith({ id: null }, "UC-USR-001", 404);
    rejectsWith({ id: "ANTRAX" }, "UC-USR-001", 404);
    rejectsWith({ id: "12abc" }, "UC-USR-001", 404);
    rejectsWith({ id: "1e3" }, "UC-USR-001", 404);
    rejectsWith({ id: NaN }, "UC-USR-001", 404);
    rejectsWith({ id: 0 }, "UC-USR-001", 404);
    rejectsWith({ id: -5 }, "UC-USR-001", 404);
    rejectsWith({ id: 1.5 }, "UC-USR-001", 404);
  });

  it("id fuera del rango de INTEGER de Postgres: 404, no 500", () => {
    rejectsWith({ id: 2_147_483_648 }, "UC-USR-001", 404);
    assert.equal(getActorId(req({ id: 2_147_483_647 })), 2_147_483_647);
  });
});
