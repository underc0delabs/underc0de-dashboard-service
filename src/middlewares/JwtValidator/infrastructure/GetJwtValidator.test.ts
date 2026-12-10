import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import jwt from "jsonwebtoken";

// La configuración se lee al importar: definirla antes de cargar el validador.
process.env.SECRETPRIVATEKEY = "test-dashboard-secret";
process.env.APP_AUTH_SECRET = "test-app-key";
process.env.FORUM_JWT_SECRET = "test-forum-secret";

const { default: getJwtValidator } = await import("./GetJwtValidator.js");
const { ForumAccountResolver } = await import("../../../modules/forumLink/core/forumAccountResolver.js");

// Ninguna prueba debe salir a la red: la API del foro responde "token inválido".
(axios as any).get = async () => ({ status: 401, data: {} });

const DAY = 86_400;
const T0 = 1_700_000_000; // segundos
const USERS: Record<string, any> = {
  "10": { id: 10, username: "victima", email: "victima@x.com", status: true, createdAt: new Date(T0 * 1000) },
  "20": { id: 20, username: "Atacante", email: "atacante@x.com", status: true, createdAt: new Date(T0 * 1000) },
  "30": { id: 30, username: "Carbunco", email: "app@otro.com", status: true, createdAt: new Date(T0 * 1000) },
  // Cuenta creada desde el panel: no tiene cuenta del foro.
  "40": { id: 40, username: "sinforo", email: "sinforo@x.com", status: true, createdAt: new Date(T0 * 1000) },
  // Nombre de un miembro (61) y email de otro (62): ambigua.
  "60": { id: 60, username: "amb", email: "amb@x.com", status: true, createdAt: new Date(T0 * 1000) },
  "70": { id: 70, username: "dormido", email: "dormido@x.com", status: true, createdAt: new Date(T0 * 1000) },
};

/** Miembros del foro (id_member → datos). Los atacantes se registran después. */
const MEMBERS: Record<number, any> = {
  11: { idMember: 11, memberName: "victima", email: "victima@x.com", registeredAt: T0 - 30 * DAY },
  21: { idMember: 21, memberName: "Atacante", email: "atacante@x.com", registeredAt: T0 - 30 * DAY },
  31: { idMember: 31, memberName: "carbunco", email: "foro@distinto.com", registeredAt: T0 - 30 * DAY },
  // Registraron en el foro, después de que existiera la cuenta 40 (alta desde el panel),
  // solo su nombre (41) o solo su email (42).
  41: { idMember: 41, memberName: "sinforo", email: "otro41@x.com", registeredAt: T0 + 10 * DAY },
  42: { idMember: 42, memberName: "otro42", email: "sinforo@x.com", registeredAt: T0 + 10 * DAY },
  // ...o los dos (43): tampoco alcanza, el foro no verifica el email al registrarse.
  43: { idMember: 43, memberName: "sinforo", email: "sinforo@x.com", registeredAt: T0 + 10 * DAY },
  61: { idMember: 61, memberName: "amb", email: "otra61@x.com", registeredAt: T0 - 30 * DAY },
  62: { idMember: 62, memberName: "otro62", email: "amb@x.com", registeredAt: T0 - 30 * DAY },
  // Cuenta del foro desactivada (por ejemplo, cambió el email y no lo validó).
  71: { idMember: 71, memberName: "dormido", email: "dormido@x.com", registeredAt: T0 - 30 * DAY, isActivated: 2 },
  // Registró en el foro un email que coincide con la víctima (el foro no lo verifica).
  50: { idMember: 50, memberName: "otro", email: "VICTIMA@x.com", registeredAt: T0 - 60 * DAY },
};

const userRepository: any = {
  getById: async (id: string) => USERS[String(id)] ?? null,
  getOneByEmailIgnoreCase: async (email: string) =>
    Object.values(USERS).find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null,
  getOneByUsernameIgnoreCase: async (name: string) =>
    Object.values(USERS).find((u) => u.username.toLowerCase() === name.toLowerCase()) ?? null,
};

/** Vínculos en memoria; la víctima ya está vinculada a su miembro (11). */
const LINKS = new Map<number, { appUserId: number; forumMemberId: number; forumRegisteredAt: number }>([
  [11, { appUserId: 10, forumMemberId: 11, forumRegisteredAt: T0 - 30 * DAY }],
]);
const links: any = {
  findByMember: async (id: number) => LINKS.get(id) ?? null,
  findByUsers: async (ids: number[]) =>
    new Map([...LINKS.values()].filter((l) => ids.includes(l.appUserId)).map((l) => [l.appUserId, l])),
  create: async (l: any) => {
    if (LINKS.has(l.forumMemberId) || [...LINKS.values()].some((x) => x.appUserId === l.appUserId)) return false;
    LINKS.set(l.forumMemberId, l);
    return true;
  },
};
const otherMemberMatches = async (name: string, email: string, exclude: number) =>
  Object.values(MEMBERS).some(
    (m) =>
      m.idMember !== exclude &&
      ((name && m.memberName.toLowerCase() === name.toLowerCase()) ||
        (email && m.email.toLowerCase() === email.toLowerCase())),
  );
const resolver = ForumAccountResolver({
  users: userRepository,
  links,
  findMember: async (id: number) => MEMBERS[id] ?? null,
  otherMemberMatches,
  log: () => {},
});
const adminUserRepository: any = {
  getById: async (id: string) => (id === "1" ? { id: 1, status: true, rol: "Admin" } : null),
};

const validator = getJwtValidator(adminUserRepository, userRepository, undefined, resolver);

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
const memberOf = (email: string, memberName: string) =>
  Number(
    Object.values(MEMBERS).find(
      (m) => m.email.toLowerCase() === email.toLowerCase() && m.memberName.toLowerCase() === memberName.toLowerCase(),
    )?.idMember ?? 999,
  );
const forumToken = (email: string, memberName: string, idMember = memberOf(email, memberName)) =>
  jwt.sign({ data: { email, member_name: memberName, id_member: idMember } }, "test-forum-secret");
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

test("cuenta del foro con otro email pero mismo usuario (miembro anterior a la cuenta): se vincula y entra", async () => {
  const r = await run({
    authorization: `Bearer ${forumToken("foro@distinto.com", "carbunco")}`,
    ...appKey("30"),
  });
  assert.equal(r.status, 200);
  assert.equal(r.auth.id, "30");
  assert.equal(LINKS.get(31)?.appUserId, 30);
  // Después entra igual sin X-User-Id (rutas "me" como la billetera).
  const again = await run({ authorization: `Bearer ${forumToken("foro@distinto.com", "carbunco")}` });
  assert.equal(again.auth.id, "30");
});

test("miembro del foro registrado DESPUÉS de la cuenta (con su nombre, su email o los dos): no entra", async () => {
  for (const [email, name] of [["otro41@x.com", "sinforo"], ["sinforo@x.com", "otro42"], ["sinforo@x.com", "sinforo"]]) {
    for (const headers of [{}, appKey("40")]) {
      const r = await run({ authorization: `Bearer ${forumToken(email, name)}`, ...headers });
      assert.equal(r.status, 401, `${name} ${JSON.stringify(headers)}`);
    }
  }
  assert.equal(LINKS.has(41) || LINKS.has(42) || LINKS.has(43), false);
});

test("cuenta ambigua (nombre de un miembro, email de otro): no se vincula sola", async () => {
  for (const id of [61, 62]) {
    const m = MEMBERS[id];
    const r = await run({ authorization: `Bearer ${forumToken(m.email, m.memberName)}`, ...appKey("60") });
    assert.equal(r.status, 401);
  }
  assert.equal(LINKS.has(61) || LINKS.has(62), false);
});

test("miembro del foro desactivado: no entra ni se vincula", async () => {
  const r = await run({ authorization: `Bearer ${forumToken("dormido@x.com", "dormido")}` });
  assert.equal(r.status, 401);
  assert.equal(LINKS.has(71), false);
});

test("otro miembro con el email de una cuenta ya vinculada: no entra a esa cuenta", async () => {
  for (const headers of [{}, appKey("10")]) {
    const r = await run({ authorization: `Bearer ${forumToken("VICTIMA@x.com", "otro")}`, ...headers });
    assert.equal(r.status, 401);
  }
});

test("id_member reusado (fecha de alta distinta a la del vínculo): no entra", async () => {
  const saved = MEMBERS[11];
  MEMBERS[11] = { ...saved, registeredAt: T0 + 100 * DAY };
  const r = await ForumAccountResolver({
    users: userRepository,
    links,
    findMember: async (id: number) => MEMBERS[id] ?? null,
    otherMemberMatches,
    log: () => {},
  }).resolve({ idMember: 11, email: "victima@x.com", memberName: "victima" }, null);
  MEMBERS[11] = saved;
  assert.equal(r.userId, null);
});

test("token del foro sin id_member: no entra", async () => {
  const token = jwt.sign({ data: { email: "victima@x.com", member_name: "victima" } }, "test-forum-secret");
  assert.equal((await run({ authorization: `Bearer ${token}` })).status, 401);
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
  }, resolver);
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
  }, resolver);
  let ok = false;
  const req: any = { header: (n: string) => ({ authorization: `Bearer ${appToken(20)}` } as any)[n.toLowerCase()], method: "GET", path: "/t" };
  const res: any = { status: () => res, json: () => res };
  await tracked(req, res, () => {
    ok = true;
  });
  assert.equal(ok, true);
});
