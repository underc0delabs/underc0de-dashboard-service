import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildOnlineMembers,
  createOnlineMembersCache,
  publicMemberName,
  type OnlineMemberRow,
  type OnlineMembersResult,
} from "./onlineMembers.js";

const row = (o: Partial<OnlineMemberRow> & { memberId: number }): OnlineMemberRow => ({
  realName: `user${o.memberId}`,
  memberName: `login${o.memberId}`,
  avatar: null,
  lastSeen: 1000,
  inApp: false,
  ...o,
});
const now = new Date("2026-12-13T12:00:00Z");

test("nombre público: real_name, si no member_name; sin caracteres de control", () => {
  assert.equal(publicMemberName("Dinno", "dinno_login"), "Dinno");
  assert.equal(publicMemberName("  ", "dinno_login"), "dinno_login");
  assert.equal(publicMemberName("a\u0000b\u202ec", null), "abc");
  assert.equal(publicMemberName(null, undefined), null);
  assert.equal(publicMemberName("x".repeat(200), null)?.length, 80);
});

test("orden: primero la app, después actividad más reciente", () => {
  const res = buildOnlineMembers(
    [
      row({ memberId: 1, lastSeen: 500 }),
      row({ memberId: 2, lastSeen: 900 }),
      row({ memberId: 3, lastSeen: 100, inApp: true }),
      row({ memberId: 4, lastSeen: 800, inApp: true }),
    ],
    new Map([[3, 77]]),
    { windowMinutes: 15, now },
  );
  assert.deepEqual(res.members.map((m) => m.forumMemberId), [4, 3, 2, 1]);
  assert.equal(res.members[1].appUserId, 77);
  assert.equal("appUserId" in res.members[0], false);
  assert.equal(res.total, 4);
  assert.equal(res.truncated, false);
  assert.equal(res.windowMinutes, 15);
  assert.equal(res.generatedAt, now.toISOString());
});

test("solo campos públicos: nada de email, ip, sesión, url ni lastSeen", () => {
  const res = buildOnlineMembers(
    [{ ...row({ memberId: 5, avatar: "https://cdn.x/a.png" }), email: "a@b.c", ip: "1.2.3.4", url: "?action=pm" } as OnlineMemberRow],
    new Map(),
    { windowMinutes: 15, now },
  );
  assert.deepEqual(Object.keys(res.members[0]).sort(), ["avatarUrl", "forumMemberId", "inApp", "name"]);
  assert.equal(res.members[0].avatarUrl, "https://cdn.x/a.png");
});

test("avatar solo https; filas inválidas y duplicadas se descartan", () => {
  const res = buildOnlineMembers(
    [
      row({ memberId: 6, avatar: "javascript:alert(1)" }),
      row({ memberId: 6, lastSeen: 2000, inApp: true }),
      row({ memberId: 0 }),
      row({ memberId: -3 }),
      row({ memberId: 1.5 }),
      row({ memberId: 7, realName: "", memberName: "" }),
      row({ memberId: 8, avatar: "http://inseguro/a.png" }),
    ],
    new Map([[6, 0]]),
    { windowMinutes: 15, now },
  );
  assert.deepEqual(res.members.map((m) => m.forumMemberId), [6, 8]);
  assert.equal(res.members[0].inApp, true);
  assert.equal(res.members[0].avatarUrl, null);
  assert.equal("appUserId" in res.members[0], false);
  assert.equal(res.members[1].avatarUrl, null);
});

test("corta en el límite y avisa", () => {
  const rows = Array.from({ length: 5 }, (_, i) => row({ memberId: i + 1, lastSeen: i }));
  const res = buildOnlineMembers(rows, new Map(), { windowMinutes: 15, now, limit: 3 });
  assert.equal(res.members.length, 3);
  assert.equal(res.total, 5);
  assert.equal(res.truncated, true);
});

test("caché: una consulta por ventana y dato viejo si el foro falla", async () => {
  let t = 0;
  let calls = 0;
  let fail = false;
  const data: OnlineMembersResult = { members: [], total: 0, truncated: false, windowMinutes: 15, generatedAt: "x" };
  const get = createOnlineMembersCache(
    async () => {
      calls++;
      if (fail) throw new Error("caído");
      return data;
    },
    { ttlMs: 100, staleMs: 1000, now: () => t },
  );
  await Promise.all([get(), get(), get()]);
  assert.equal(calls, 1);
  t = 50;
  await get();
  assert.equal(calls, 1);
  t = 200;
  fail = true;
  assert.equal(await get(), data);
  t = 5000;
  await assert.rejects(get());
});
