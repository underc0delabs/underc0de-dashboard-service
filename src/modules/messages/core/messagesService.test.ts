import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { MessagesService } from "./messagesService.js";
import { buildMessagesRouter } from "../infrastructure/MessagesRoutes.js";
import type { IPmGateway, PmRow } from "../infrastructure/smfPmGateway.js";
import type { IForumPmApi } from "../infrastructure/forumPmApi.js";
import type { AppUserCard, ISocialLookups } from "../infrastructure/socialLookups.js";

const quiet = { warn() {}, error() {} };
const code = (c: string) => (e: any) => e?.code === c;

const card = (userId: number, forumMemberId: number): AppUserCard => ({
  userId,
  forumMemberId,
  username: `u${userId}`,
  displayName: `User ${userId}`,
  avatar: null,
});

const setup = (opts: {
  links?: Record<number, number>;
  friends?: Array<[number, number]>;
  thread?: PmRow[];
  unreadFrom?: boolean;
  sendResult?: Awaited<ReturnType<IForumPmApi["send"]>>;
  lastSubject?: string | null;
  blocked?: Array<[number, number]>;
} = {}) => {
  const links = opts.links ?? { 1: 100, 2: 200, 3: 300 };
  const friends = opts.friends ?? [[1, 2]];
  const calls: string[] = [];
  const pushes: any[] = [];
  const pm: IPmGateway = {
    isAvailable: () => true,
    listIndex: async (me) => {
      calls.push(`listIndex:${me}`);
      return [
        { pmId: 11, otherMemberId: 200, fromMe: false, unread: true },
        { pmId: 12, otherMemberId: 900, fromMe: true, unread: false },
      ];
    },
    fetchVisiblePms: async (me, ids) => {
      calls.push(`visible:${me}:${ids.join(",")}`);
      return ids.map((id) => ({ pmId: id, fromMemberId: id === 11 ? 200 : me, msgtime: 1_700_000_000, subject: "s", body: "[b]hola[/b]" }));
    },
    fetchThread: async (me, other, before, limit) => {
      calls.push(`thread:${me}:${other}:${before}:${limit}`);
      return opts.thread ?? [];
    },
    hasUnreadFrom: async () => Boolean(opts.unreadFrom),
    countUnread: async (me) => (me === 100 ? 3 : 0),
    lastSubjectBetween: async () => (opts.lastSubject === undefined ? "Hola &amp; chau" : opts.lastSubject),
    // El miembro 999 no existe en el foro.
    members: async (ids) =>
      new Map(
        ids
          .filter((id) => id !== 999)
          .map((id) => [id, { memberId: id, memberName: `m${id}`, realName: `Real ${id}`, avatar: "http://insecure/a.png" }]),
      ),
    listNewPms: async () => [],
    maxPmId: async () => 0,
  };
  const sent: any[] = [];
  const api: IForumPmApi = {
    isConfigured: () => true,
    send: async (input) => {
      sent.push(input);
      return opts.sendResult ?? { ok: true, pmId: 555, msgtime: 1_700_000_100 };
    },
    markRead: async (input) => {
      calls.push(`markRead:${input.member}:${input.fromMember}`);
      return true;
    },
  };
  const byMember = new Map(Object.entries(links).map(([u, m]) => [m, card(Number(u), m)]));
  const social: ISocialLookups = {
    forumMemberOf: async (u) => links[u] ?? null,
    appUsersByMembers: async (ids) => new Map(ids.filter((m) => byMember.has(m)).map((m) => [m, byMember.get(m)!])),
    appUser: async (u) => (links[u] ? card(u, links[u]) : null),
    areFriends: async (a, b) => friends.some(([x, y]) => (x === a && y === b) || (x === b && y === a)),
    isBlockedBetween: async (a, b) =>
      (opts.blocked ?? []).some(([x, y]) => (x === a && y === b) || (x === b && y === a)),
    friendsAmong: async (u, ids) =>
      new Set(ids.filter((id) => friends.some(([x, y]) => (x === u && y === id) || (x === id && y === u)))),
  };
  const service = MessagesService({
    pm,
    api,
    social,
    notify: async (req) => {
      pushes.push(req);
    },
    log: quiet,
  });
  return { service, calls, sent, pushes };
};

test("sin cuenta del foro vinculada: 409 con código claro en todas las rutas", async () => {
  const { service, calls } = setup({ links: {} });
  await assert.rejects(service.unreadCount(1), (e: any) => e.code === "UC-MSG-001" && e.status === 409);
  await assert.rejects(service.conversations(1, {}), code("UC-MSG-001"));
  await assert.rejects(service.thread(1, "200", {}), code("UC-MSG-001"));
  await assert.rejects(service.send(1, "200", "hola"), code("UC-MSG-001"));
  assert.deepEqual(calls, []);
});

test("todas las lecturas usan SOLO el miembro vinculado de quien pide (no hay IDOR por parámetros)", async () => {
  const { service, calls } = setup();
  await service.conversations(1, { member: "300", page: "1" });
  await service.thread(1, "200", { before: "50", me: "300" });
  assert.ok(calls.includes("listIndex:100"));
  assert.ok(calls.includes("thread:100:200:50:31"));
  assert.ok(calls.every((c) => !c.includes(":300")));
  assert.deepEqual(await service.unreadCount(1), { unread: 3 });
});

test("conversaciones: datos de la app solo para amigos y del foro (avatar solo https) para el resto", async () => {
  const noFriends = await setup({ friends: [] }).service.conversations(1, {});
  assert.equal(noFriends.items[1].otherUser.userId, null);
  assert.equal(noFriends.items[1].otherUser.displayName, "Real 200");
  const { service } = setup();
  const { items, hasMore } = await service.conversations(1, {});
  assert.equal(hasMore, false);
  assert.equal(items.length, 2);
  const [first, second] = items;
  assert.deepEqual(first.otherUser, { userId: null, forumMemberId: 900, username: "m900", displayName: "Real 900", avatar: null });
  assert.equal(first.lastMessage.fromMe, true);
  assert.equal(second.otherUser.userId, 2);
  assert.equal(second.unread, 1);
  assert.equal(second.lastMessage.preview, "hola");
});

test("conversación: orden ascendente, 30 por página, canReply solo con amigos y marca leídos", async () => {
  const rows = Array.from({ length: 31 }, (_, i) => ({
    pmId: 100 - i,
    fromMemberId: i % 2 ? 100 : 200,
    msgtime: 1_700_000_000 + (100 - i),
    subject: "s",
    body: "b",
  }));
  const { service, calls } = setup({ thread: rows, unreadFrom: true });
  const result = await service.thread(1, "200", {});
  assert.equal(result.hasMore, true);
  assert.equal(result.items.length, 30);
  assert.equal(result.items[0].id, 71);
  assert.equal(result.items[29].id, 100);
  assert.equal(result.canReply, true);
  assert.ok(calls.includes("markRead:100:200"));

  const other = await setup().service.thread(1, "300", {});
  // No es amigo pero existe en el foro: se le puede responder.
  assert.equal(other.canReply, true);
  // Tiene cuenta de la app pero no es amigo: no se revela (ni userId ni nombre de la app).
  assert.deepEqual(other.otherUser, { userId: null, forumMemberId: 300, username: "m300", displayName: "Real 300", avatar: null });
  // Miembro del foro sin cuenta en la app: también se le puede escribir.
  const forumOnly = await setup().service.thread(1, "900", {});
  assert.equal(forumOnly.canReply, true);
  assert.equal(forumOnly.otherUser.userId, null);
  // No existe en el foro o hay bloqueo en la app: no.
  assert.equal((await setup().service.thread(1, "999", {})).canReply, false);
  assert.equal((await setup({ blocked: [[1, 3]] }).service.thread(1, "300", {})).canReply, false);
});

test("enviar: no existe en el foro o bloqueo → 403 sin llamar a api-foro; valida el cuerpo y avisa con push", async () => {
  const a = setup({ blocked: [[1, 3]] });
  await assert.rejects(a.service.send(1, "999", "hola"), (e: any) => e.code === "UC-MSG-003" && e.status === 403);
  await assert.rejects(a.service.send(1, "300", "hola"), code("UC-MSG-003"));
  await assert.rejects(a.service.send(1, "100", "hola"), code("UC-MSG-002"));
  await assert.rejects(a.service.send(1, "200", "   "), code("UC-MSG-005"));
  assert.equal(a.sent.length, 0);

  const result = await a.service.send(1, "200", "Hola\r\nche");
  assert.deepEqual(result, { id: 555, sentAt: new Date(1_700_000_100_000).toISOString() });
  assert.deepEqual(a.sent[0], { fromMember: 100, toMember: 200, subject: "Re: Hola & chau", body: "Hola\nche" });
  await new Promise((r) => setImmediate(r));
  assert.equal(a.pushes.length, 1);
  assert.equal(a.pushes[0].type, "private_message");
  assert.deepEqual(a.pushes[0].audience.userIds, [2]);
  assert.equal(a.pushes[0].pushData.forumMemberId, "100");
  assert.equal(a.pushes[0].title, "Nuevo mensaje de User 1");
});

test("enviar: si el destinatario lo ignora en el foro → 403; si api-foro falla → 502", async () => {
  await assert.rejects(
    setup({ sendResult: { ok: false, reason: "ignored" } }).service.send(1, "200", "x"),
    (e: any) => e.code === "UC-MSG-004" && e.status === 403,
  );
  await assert.rejects(
    setup({ sendResult: { ok: false, reason: "forbidden" } }).service.send(1, "200", "x"),
    (e: any) => e.code === "UC-MSG-006" && e.status === 403,
  );
  await assert.rejects(
    setup({ sendResult: { ok: false, reason: "failed" } }).service.send(1, "200", "x"),
    (e: any) => e.code === "UC-MSG-502" && e.status === 502,
  );
});

test("rutas: 401 sin usuario de la app, y el envío corta en 20 por minuto por usuario", async () => {
  let sends = 0;
  const fake: any = {
    conversations: async () => ({ items: [], hasMore: false }),
    unreadCount: async () => ({ unread: 0 }),
    thread: async () => ({}),
    send: async () => {
      sends += 1;
      return { id: sends, sentAt: "x" };
    },
  };
  const auth = (req: any, _res: any, next: any) => {
    const h = req.header("x-test-user");
    if (h) req.auth = { id: h, isDashboardUser: h === "panel" };
    next();
  };
  const app = express();
  app.use(express.json());
  app.use(buildMessagesRouter(auth as any, fake));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as any).port;
  const post = (user?: string) =>
    fetch(`http://127.0.0.1:${port}/messages/with/200`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(user ? { "x-test-user": user } : {}) },
      body: JSON.stringify({ body: "hola" }),
    });
  try {
    assert.equal((await post()).status, 401);
    assert.equal((await post("panel")).status, 401);
    const statuses: number[] = [];
    for (let i = 0; i < 21; i += 1) statuses.push((await post("7")).status);
    assert.deepEqual(statuses.slice(0, 20), Array(20).fill(200));
    assert.equal(statuses[20], 429);
    assert.equal(sends, 20);
    // Otro usuario desde la misma IP todavía puede (límite por IP: 30/min).
    assert.equal((await post("8")).status, 200);
  } finally {
    server.close();
  }
});

test("enviar a no amigos: se puede, la push usa el nombre del foro y hay tope de conversaciones nuevas", async () => {
  // 300 tiene cuenta en la app pero no es amigo; conversación ya existente.
  const a = setup();
  await a.service.send(1, "300", "hola");
  assert.equal(a.sent.length, 1);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(a.pushes[0].audience.userIds, [3]);
  assert.equal(a.pushes[0].title, "Nuevo mensaje de Real 100");

  // Miembro solo del foro: se envía y no hay push.
  const b = setup();
  await b.service.send(1, "900", "hola");
  await new Promise((r) => setImmediate(r));
  assert.equal(b.sent.length, 1);
  assert.equal(b.pushes.length, 0);

  // Conversaciones nuevas con no amigos: 10 por día; con amigos no cuenta.
  const c = setup({ lastSubject: null });
  for (let i = 0; i < 10; i++) await c.service.send(1, String(1000 + i), "hola");
  await assert.rejects(c.service.send(1, "2000", "hola"), (e: any) => e.code === "UC-MSG-007" && e.status === 429);
  await c.service.send(1, "200", "hola amigo");
  assert.equal(c.sent.length, 11);
});
