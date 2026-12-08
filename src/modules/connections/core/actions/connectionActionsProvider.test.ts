import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { getConnectionActions, isValidUserId } from "./connectionActionsProvider.js";
import {
  ConnectionControllers,
  getActorId,
} from "../../infrastructure/controllers/ConnectionControllers.js";
import type { IConnectionRepository } from "../../infrastructure/repository/ConnectionRepository.js";

/**
 * Repo falso: cualquier método no definido explota, como haría Postgres con un
 * id inválido. Así el test detecta si un id malo llega a la base.
 */
const makeRepo = (overrides: Partial<IConnectionRepository> = {}) => {
  const calls: string[] = [];
  const repo = new Proxy(overrides as IConnectionRepository, {
    get(target, prop: string) {
      const fn = (target as any)[prop];
      return async (...args: unknown[]) => {
        calls.push(prop);
        if (!fn) throw new Error(`DB: ${prop}(${args.join(",")}) no esperado`);
        return fn(...args);
      };
    },
  });
  return { repo, calls };
};

const activeUser = (id: number) => ({
  id,
  username: `u${id}`,
  name: "U",
  lastname: null,
  avatar: null,
  status: true,
  is_pro: false,
  shareCode: null,
});

const fakeRes = () => {
  const out: { status?: number; body?: any } = {};
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  } as unknown as Response;
  return { res, out };
};

const waitFor = async (out: { status?: number }) => {
  for (let i = 0; i < 50 && out.status == null; i++) {
    await new Promise((r) => setImmediate(r));
  }
};

test("isValidUserId solo acepta enteros positivos de Postgres", () => {
  assert.equal(isValidUserId(1), true);
  assert.equal(isValidUserId(2147483647), true);
  for (const bad of [NaN, 0, -1, 1.5, 2147483648, Infinity, "1", undefined, null]) {
    assert.equal(isValidUserId(bad), false, String(bad));
  }
});

test("ensureShareCode con id NaN da UserNotExistException sin tocar la DB", async () => {
  const { repo, calls } = makeRepo();
  const actions = getConnectionActions(repo);
  await assert.rejects(actions.ensureShareCode(NaN), { name: "UserNotExistException" });
  assert.deepEqual(calls, []);
});

test("ensureShareCode devuelve el código existente de un usuario activo", async () => {
  const { repo } = makeRepo({
    findUserById: async (id: number) => activeUser(id),
    getUserShareCode: async () => "abc123",
  } as Partial<IConnectionRepository>);
  const actions = getConnectionActions(repo);
  assert.deepEqual(await actions.ensureShareCode(7), { shareCode: "abc123" });
});

test("ensureShareCode de usuario inactivo da UserNotActiveException", async () => {
  const { repo } = makeRepo({
    findUserById: async (id: number) => ({ ...activeUser(id), status: false }),
  } as Partial<IConnectionRepository>);
  const actions = getConnectionActions(repo);
  await assert.rejects(actions.ensureShareCode(7), { name: "UserNotActiveException" });
});

test("acceptFriendRequest con id de conexión no UUID da 'no encontrada' sin consultar", async () => {
  const { repo, calls } = makeRepo({
    findUserById: async (id: number) => activeUser(id),
  } as Partial<IConnectionRepository>);
  const actions = getConnectionActions(repo);
  await assert.rejects(actions.acceptFriendRequest(7, "1 OR 1=1"), {
    name: "ConnectionNotFoundException",
  });
  assert.deepEqual(calls, ["findUserById"]);
});

test("getActorId: token del foro sin cuenta de la app o token del panel → NaN", () => {
  const req = (auth: unknown) => ({ auth }) as unknown as Request;
  assert.ok(Number.isNaN(getActorId(req(undefined))));
  assert.ok(Number.isNaN(getActorId(req({ isNewUser: true, email: "x@y.z" }))));
  assert.ok(Number.isNaN(getActorId(req({ id: "3", isDashboardUser: true }))));
  assert.equal(getActorId(req({ id: "42" })), 42);
});

test("GET share-code sin cuenta de la app responde 404 seguro, no 500", async () => {
  const { repo, calls } = makeRepo();
  const controllers = ConnectionControllers(getConnectionActions(repo));
  const { res, out } = fakeRes();
  const req = { auth: { isNewUser: true, email: "nuevo@foro.org" } } as unknown as Request;
  controllers.ensureShareCode(req, res);
  await waitFor(out);
  assert.equal(out.status, 404);
  assert.equal(out.body.success, false);
  assert.equal(out.body.msg, "Usuario inexistente");
  assert.equal(JSON.stringify(out.body).includes("stack"), false);
  assert.deepEqual(calls, []);
});
