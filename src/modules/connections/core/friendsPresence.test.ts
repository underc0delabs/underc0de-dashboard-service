import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildFriendsPresence,
  createFriendsPresenceService,
  type FriendsPresenceDeps,
  type MemberPresenceRow,
} from "./friendsPresence.js";

const NOW = new Date("2026-12-13T15:00:00Z");
const nowSec = NOW.getTime() / 1000;
const row = (memberId: number, extra: Partial<MemberPresenceRow> = {}): MemberPresenceRow => ({
  memberId,
  showOnline: true,
  lastSeen: 0,
  inApp: false,
  lastLogin: 0,
  ...extra,
});

test("conectado, desde la app y última actividad", () => {
  const links = new Map([[10, 100], [11, 101]]);
  const out = buildFriendsPresence(
    [10, 11],
    links,
    {
      windowMinutes: 15,
      rows: [
        row(100, { lastSeen: nowSec - 60, inApp: true, lastLogin: nowSec - 3600 }),
        row(101, { lastLogin: nowSec - 7200 }),
      ],
    },
    NOW,
  );
  assert.equal(out.available, true);
  assert.equal(out.windowMinutes, 15);
  assert.deepEqual(out.friends[0], {
    userId: 10,
    forumMemberId: 100,
    online: true,
    inApp: true,
    lastActiveAt: new Date((nowSec - 60) * 1000).toISOString(),
  });
  assert.deepEqual(out.friends[1], {
    userId: 11,
    forumMemberId: 101,
    online: false,
    inApp: false,
    lastActiveAt: new Date((nowSec - 7200) * 1000).toISOString(),
  });
});

test("privacidad: show_online = 0 sale desconectado y sin última actividad", () => {
  const out = buildFriendsPresence(
    [10],
    new Map([[10, 100]]),
    { windowMinutes: 15, rows: [row(100, { showOnline: false, lastSeen: nowSec - 5, inApp: true, lastLogin: nowSec - 5 })] },
    NOW,
  );
  assert.deepEqual(out.friends, [{ userId: 10, forumMemberId: 100, online: false, inApp: false, lastActiveAt: null }]);
});

test("sin cuenta del foro vinculada o sin fila (inactiva): desconectado", () => {
  const out = buildFriendsPresence([10, 11], new Map([[11, 101]]), { windowMinutes: 15, rows: [] }, NOW);
  assert.deepEqual(out.friends, [
    { userId: 10, forumMemberId: null, online: false, inApp: false, lastActiveAt: null },
    { userId: 11, forumMemberId: 101, online: false, inApp: false, lastActiveAt: null },
  ]);
});

test("las filas de miembros que no son amigos se ignoran; ids inválidos y repetidos fuera", () => {
  const out = buildFriendsPresence(
    [10, 10, 0, -1, 1.5 as number],
    new Map([[10, 100]]),
    { windowMinutes: 15, rows: [row(100), row(999, { lastSeen: nowSec })] },
    NOW,
  );
  assert.equal(out.friends.length, 1);
  assert.equal(out.friends[0].userId, 10);
  assert.ok(!JSON.stringify(out).includes("999"));
});

test("fecha en el futuro (reloj desfasado): se recorta a ahora", () => {
  const out = buildFriendsPresence([10], new Map([[10, 100]]), { windowMinutes: 15, rows: [row(100, { lastSeen: nowSec + 600 })] }, NOW);
  assert.equal(out.friends[0].lastActiveAt, NOW.toISOString());
});

test("foro caído: available = false y todos desconectados", () => {
  const out = buildFriendsPresence([10], new Map([[10, 100]]), null, NOW);
  assert.equal(out.available, false);
  assert.deepEqual(out.friends, [{ userId: 10, forumMemberId: 100, online: false, inApp: false, lastActiveAt: null }]);
});

const makeDeps = (over: Partial<FriendsPresenceDeps> = {}) => {
  const calls = { friends: [] as number[], links: [] as number[][], presence: [] as number[][] };
  const deps: FriendsPresenceDeps = {
    listFriendIds: async (actor) => {
      calls.friends.push(actor);
      return [2, 3, 4];
    },
    forumMembersOf: async (ids) => {
      calls.links.push(ids);
      return new Map([[2, 20], [3, 30]]);
    },
    fetchPresence: async (ids) => {
      calls.presence.push(ids);
      return { windowMinutes: 15, rows: [row(20, { lastSeen: nowSec - 30 }), row(30)] };
    },
    ...over,
  };
  return { deps, calls };
};

test("servicio: una consulta al foro con solo los miembros vinculados de los amigos de quien llama", async () => {
  const { deps, calls } = makeDeps();
  const svc = createFriendsPresenceService(deps, { ttlMs: 30_000, now: () => NOW.getTime() });
  const out = await svc.get(1);
  assert.deepEqual(calls.friends, [1]);
  assert.deepEqual(calls.presence, [[20, 30]]);
  assert.deepEqual(
    out.friends.map((f) => [f.userId, f.online]),
    [[2, true], [3, false], [4, false]],
  );
});

test("servicio: caché por usuario y una sola consulta en vuelo", async () => {
  let t = NOW.getTime();
  const { deps, calls } = makeDeps();
  const svc = createFriendsPresenceService(deps, { ttlMs: 30_000, now: () => t });
  await Promise.all([svc.get(1), svc.get(1)]);
  await svc.get(1);
  assert.equal(calls.presence.length, 1);
  await svc.get(5); // otro usuario: su propia consulta
  assert.deepEqual(calls.friends, [1, 5]);
  t += 31_000;
  await svc.get(1);
  assert.equal(calls.presence.length, 3);
});

test("servicio: si el foro falla, responde igual (available = false) y no lo cachea", async () => {
  let fail = true;
  const { deps, calls } = makeDeps({
    fetchPresence: async (ids) => {
      calls.presence.push(ids);
      if (fail) throw new Error("ECONNREFUSED");
      return { windowMinutes: 15, rows: [] };
    },
  });
  const svc = createFriendsPresenceService(deps, { ttlMs: 30_000, now: () => NOW.getTime() });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const out = await svc.get(1);
    assert.equal(out.available, false);
    assert.ok(out.friends.every((f) => !f.online));
  } finally {
    console.warn = warn;
  }
  fail = false;
  const again = await svc.get(1);
  assert.equal(again.available, true);
  assert.equal(calls.presence.length, 2);
});

test("servicio: sin amigos no consulta el foro; id inválido se rechaza", async () => {
  const { deps, calls } = makeDeps({ listFriendIds: async () => [] });
  const svc = createFriendsPresenceService(deps, { ttlMs: 30_000 });
  const out = await svc.get(1);
  assert.deepEqual(out.friends, []);
  assert.equal(calls.presence.length, 0);
  await assert.rejects(svc.get(0));
  await assert.rejects(svc.get(Number.NaN));
});

test("servicio: la caché no crece sin límite", async () => {
  // Con 2 entradas como máximo, al pedir el 3 se desaloja el 1: vuelve a consultar.
  let asked = 0;
  const { deps: d2 } = makeDeps({ listFriendIds: async () => { asked++; return [2]; } });
  const svc2 = createFriendsPresenceService(d2, { ttlMs: 30_000, maxEntries: 2, now: () => NOW.getTime() });
  await svc2.get(1);
  await svc2.get(2);
  await svc2.get(3);
  await svc2.get(1);
  assert.equal(asked, 4);
  await svc2.get(3);
  assert.equal(asked, 4);
});
