import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import jwt from "jsonwebtoken";

// La configuración se lee al importar: definirla antes de cargar el validador.
process.env.SECRETPRIVATEKEY = "test-dashboard-secret";
process.env.APP_AUTH_SECRET = "test-app-key";
process.env.FORUM_JWT_SECRET = "test-forum-secret";

const { default: getJwtValidator } = await import("./GetJwtValidator.js");

// Ninguna prueba debe salir a la red: la API del foro responde "token inválido".
(axios as any).get = async () => ({ status: 401, data: {} });

const USERS: Record<string, any> = {
  "10": { id: 10, username: "victima", email: "victima@x.com", status: true },
  "20": { id: 20, username: "Atacante", email: "atacante@x.com", status: true },
  "30": { id: 30, username: "Carbunco", email: "app@otro.com", status: true },
};

const userRepository: any = {
  getById: async (id: string) => USERS[String(id)] ?? null,
  getOneByEmailIgnoreCase: async (email: string) =>
    Object.values(USERS).find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null,
};
const adminUserRepository: any = {
  getById: async (id: string) => (id === "1" ? { id: 1, status: true, rol: "Admin" } : null),
};

const validator = getJwtValidator(adminUserRepository, userRepository);

const run = async (headers: Record<string, string>) => {
  const req: any = { header: (n: string) => headers[n.toLowerCase()], method: "GET", path: "/t" };
  let status = 200;
  let nextCalled = false;
  const res: any = {
    status(code: number) {
      status = code;
      return res;
    },
    json() {
      return res;
    },
  };
  await validator(req, res, () => {
    nextCalled = true;
  });
  return { status: nextCalled ? 200 : status, auth: nextCalled ? req.auth : undefined };
};

const appToken = (id: number, opts: jwt.SignOptions = { expiresIn: 900 }) =>
  jwt.sign({ id: String(id) }, "test-dashboard-secret", opts);
const forumToken = (email: string, memberName: string) =>
  jwt.sign({ data: { email, member_name: memberName, id_member: 99 } }, "test-forum-secret");
const appKey = (userId: string) => ({ "x-app-auth-key": "test-app-key", "x-user-id": userId });

test("la clave de la app sin token ya no autentica a nadie", async () => {
  const r = await run(appKey("10"));
  assert.equal(r.status, 401);
});

test("la clave de la app con el token de otro usuario no permite hacerse pasar por la víctima", async () => {
  const r = await run({ authorization: `Bearer ${appToken(20)}`, ...appKey("10") });
  assert.equal(r.status, 401);
});

test("la clave de la app con un token del foro ajeno no permite hacerse pasar por la víctima", async () => {
  const r = await run({
    authorization: `Bearer ${forumToken("atacante@x.com", "Atacante")}`,
    ...appKey("10"),
  });
  assert.equal(r.status, 401);
});

test("la app con su propio token y su X-User-Id funciona", async () => {
  const r = await run({ authorization: `Bearer ${appToken(10)}`, ...appKey("10") });
  assert.equal(r.status, 200);
  assert.equal(r.auth.id, "10");
});

test("cuenta del foro con otro email pero mismo usuario: se acepta la cuenta vinculada", async () => {
  const r = await run({
    authorization: `Bearer ${forumToken("foro@distinto.com", "carbunco")}`,
    ...appKey("30"),
  });
  assert.equal(r.status, 200);
  assert.equal(r.auth.id, "30");
});

test("token de la app vencido hace poco y del mismo usuario: se acepta (versiones sin refresh)", async () => {
  const expired = jwt.sign(
    { id: "10", exp: Math.floor(Date.now() / 1000) - 3 * 24 * 3600 },
    "test-dashboard-secret",
  );
  const r = await run({ authorization: `Bearer ${expired}`, ...appKey("10") });
  assert.equal(r.status, 200);
  assert.equal(r.auth.id, "10");
});

test("token vencido de otro usuario o vencido hace demasiado: se rechaza", async () => {
  const expiredOther = jwt.sign(
    { id: "20", exp: Math.floor(Date.now() / 1000) - 3600 },
    "test-dashboard-secret",
  );
  assert.equal((await run({ authorization: `Bearer ${expiredOther}`, ...appKey("10") })).status, 401);
  const tooOld = jwt.sign(
    { id: "10", exp: Math.floor(Date.now() / 1000) - 200 * 24 * 3600 },
    "test-dashboard-secret",
  );
  assert.equal((await run({ authorization: `Bearer ${tooOld}`, ...appKey("10") })).status, 401);
});

test("token vencido sin clave de la app: sigue siendo 401", async () => {
  const expired = jwt.sign(
    { id: "10", exp: Math.floor(Date.now() / 1000) - 60 },
    "test-dashboard-secret",
  );
  assert.equal((await run({ authorization: `Bearer ${expired}` })).status, 401);
});

test("token de la app sin clave: funciona como siempre", async () => {
  const r = await run({ authorization: `Bearer ${appToken(20)}` });
  assert.equal(r.status, 200);
  assert.equal(r.auth.id, "20");
  assert.equal(r.auth.isAdmin, false);
});

test("token del panel (typ admin) da permisos de panel", async () => {
  const token = jwt.sign({ id: "1", typ: "admin" }, "test-dashboard-secret", { expiresIn: 900 });
  const r = await run({ authorization: `Bearer ${token}` });
  assert.equal(r.status, 200);
  assert.equal(r.auth.isDashboardUser, true);
});

test("el token del foro deja su identidad en req.auth", async () => {
  const r = await run({ authorization: `Bearer ${forumToken("victima@x.com", "victima")}` });
  assert.equal(r.status, 200);
  assert.equal(r.auth.id, "10");
  assert.equal(r.auth.forumMemberName, "victima");
});

test("avisa la actividad diaria solo para usuarios de la app (no del panel ni con 401)", async () => {
  const seen: string[] = [];
  const tracked = getJwtValidator(adminUserRepository, userRepository, (id: string) => {
    seen.push(id);
  });
  const call = async (headers: Record<string, string>) => {
    const req: any = { header: (n: string) => headers[n.toLowerCase()], method: "GET", path: "/t" };
    const res: any = { status: () => res, json: () => res };
    await tracked(req, res, () => {});
  };
  await call({ authorization: `Bearer ${appToken(20)}` });
  await call({ authorization: `Bearer ${forumToken("victima@x.com", "victima")}` });
  await call({ authorization: `Bearer ${jwt.sign({ id: "1", typ: "admin" }, "test-dashboard-secret")}` });
  await call({ authorization: "Bearer basura" });
  assert.deepEqual(seen, ["20", "10"]);
});

test("si el registro de actividad falla, la autenticación sigue", async () => {
  const tracked = getJwtValidator(adminUserRepository, userRepository, () => {
    throw new Error("boom");
  });
  let ok = false;
  const req: any = { header: (n: string) => ({ authorization: `Bearer ${appToken(20)}` } as any)[n.toLowerCase()], method: "GET", path: "/t" };
  const res: any = { status: () => res, json: () => res };
  await tracked(req, res, () => {
    ok = true;
  });
  assert.equal(ok, true);
});
