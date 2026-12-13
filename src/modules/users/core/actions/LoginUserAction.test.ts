import { describe, it } from "node:test";
import assert from "node:assert/strict";
import bcryptjs from "bcryptjs";
import { LoginUserAction } from "./LoginUserAction.js";
import { LoginUserAction as AdminLoginUserAction } from "../../../adminUsers/core/actions/LoginUserAction.js";
import { DUMMY_BCRYPT_HASH, verifyPasswordNoEnumeration } from "../../../../helpers/credentialCheck.js";
import { CODE_BY_ERROR_NAME, ERROR_CODES } from "../../../../helpers/errorCodes.js";
import configs from "../../../../configs.js";

// Solo para firmar el token del caso feliz (sin .env en los tests).
(configs as { secret_key?: string }).secret_key ||= "test-secret-for-login-tests";

const HASH = bcryptjs.hashSync("correcta", 4);

const build = (user: Record<string, unknown> | null) => {
  const compared: string[] = [];
  const hashService = {
    hash: (v: string) => v,
    compare: (plain: string, hashed: string) => {
      compared.push(hashed);
      return bcryptjs.compareSync(plain, hashed);
    },
  };
  const repo: any = { getOneByUsernameIgnoreCase: async () => user };
  const refresh: any = { save: async () => undefined };
  return { action: LoginUserAction(repo, hashService, refresh), compared };
};

const rejection = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  assert.fail("debía fallar");
};

describe("POST /login no revela si la cuenta existe", () => {
  it("usuario inexistente y contraseña incorrecta dan el mismo error (UC-AUTH-006)", async () => {
    const missing = build(null);
    const wrong = build({ id: 1, username: "ana", password: HASH, status: true });
    const a = await rejection(missing.action.execute({ username: "nadie", password: "x" }));
    const b = await rejection(wrong.action.execute({ username: "ana", password: "x" }));
    assert.equal(a.name, "WrongCredentialsException");
    assert.equal(b.name, a.name);
    assert.equal(a.message, "Usuario o contraseña incorrectos");
    assert.equal(b.message, a.message);
    assert.equal(CODE_BY_ERROR_NAME[a.name], ERROR_CODES.AUTH_WRONG_CREDENTIALS);
    assert.equal(ERROR_CODES.AUTH_WRONG_CREDENTIALS, "UC-AUTH-006");
  });

  it("si el usuario no existe igual hace un bcrypt (contra el hash fijo)", async () => {
    const missing = build(null);
    await rejection(missing.action.execute({ username: "nadie", password: "x" }));
    assert.deepEqual(missing.compared, [DUMMY_BCRYPT_HASH]);
    const wrong = build({ id: 1, username: "ana", password: HASH, status: true });
    await rejection(wrong.action.execute({ username: "ana", password: "x" }));
    assert.deepEqual(wrong.compared, [HASH]);
  });

  it("cuenta sin contraseña o con hash roto: mismo 401, nunca un 500", async () => {
    for (const password of [null, undefined, "", "no-es-bcrypt"]) {
      const t = build({ id: 1, username: "ana", password, status: true });
      const e = await rejection(t.action.execute({ username: "ana", password: "x" }));
      assert.equal(e.name, "WrongCredentialsException", String(password));
    }
    const noPass = build({ id: 1, username: "ana", password: HASH, status: true });
    const e = await rejection(noPass.action.execute({ username: "ana" } as any));
    assert.equal(e.name, "WrongCredentialsException");
  });

  it("cuenta desactivada: solo se dice con la contraseña correcta", async () => {
    const t = build({ id: 1, username: "ana", password: HASH, status: false });
    const wrong = await rejection(t.action.execute({ username: "ana", password: "x" }));
    assert.equal(wrong.name, "WrongCredentialsException");
    const right = await rejection(t.action.execute({ username: "ana", password: "correcta" }));
    assert.equal(right.name, "UserNotActiveException");
  });

  it("contraseña correcta inicia sesión y no devuelve el hash", async () => {
    const t = build({ id: 7, username: "ana", password: HASH, status: true });
    const result = await t.action.execute({ username: " ana ", password: "correcta" });
    assert.ok(result.accessToken);
    assert.equal(result.user.password, undefined);
    assert.equal(result.user.id, 7);
  });
});

describe("POST /admin-users/login tampoco revela si el email existe", () => {
  const buildAdmin = (user: Record<string, unknown> | null) => {
    const compared: string[] = [];
    const repo: any = { getOne: async () => user };
    const hashService = {
      hash: (v: string) => v,
      compare: (plain: string, hashed: string) => {
        compared.push(hashed);
        return bcryptjs.compareSync(plain, hashed);
      },
    };
    return { action: AdminLoginUserAction(repo, hashService), compared };
  };

  it("inexistente, incorrecta y desactivada con contraseña mala: mismo error", async () => {
    const missing = buildAdmin(null);
    const a = await rejection(missing.action.execute({ email: "x@y.z", password: "x" }));
    const b = await rejection(buildAdmin({ id: 1, password: HASH, status: true }).action.execute({ email: "a@b.c", password: "x" }));
    const c = await rejection(buildAdmin({ id: 1, password: HASH, status: false }).action.execute({ email: "a@b.c", password: "x" }));
    for (const e of [a, b, c]) assert.equal(e.name, "WrongCredentialsException");
    assert.deepEqual(missing.compared, [DUMMY_BCRYPT_HASH]);
  });
});

describe("verifyPasswordNoEnumeration", () => {
  it("el hash fijo es bcrypt de costo 10 y ninguna contraseña común coincide", () => {
    assert.match(DUMMY_BCRYPT_HASH, /^\$2b\$10\$/);
    assert.equal(bcryptjs.getRounds(DUMMY_BCRYPT_HASH), 10);
    for (const p of ["", "123456", "password", "admin"]) {
      assert.equal(verifyPasswordNoEnumeration(bcryptjs.compareSync, p, null), false);
    }
  });

  it("no lanza aunque compare lance", () => {
    const throwing = () => {
      throw new Error("Illegal arguments");
    };
    assert.equal(verifyPasswordNoEnumeration(throwing, "x", HASH), false);
  });
});
