import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkManualLink,
  ForumLinkError,
  forumMemberView,
  ManualLinkDeps,
  maskEmail,
  parseIds,
} from "./manualForumLink.js";
import type { ForumLink, ForumMember } from "./forumLinkPolicy.js";
import { forgetForumMember, ForumAccountResolver } from "./forumAccountResolver.js";

const T0 = 1_700_000_000;
const member = (idMember: number, patch: Partial<ForumMember> = {}): ForumMember => ({
  idMember,
  memberName: `m${idMember}`,
  email: `m${idMember}@mail.com`,
  registeredAt: T0,
  isActivated: 1,
  ...patch,
});

const deps = (
  opts: {
    users?: number[];
    members?: ForumMember[];
    links?: ForumLink[];
    forumDown?: boolean;
  } = {},
): ManualLinkDeps => {
  const users = new Set(opts.users ?? [10]);
  const members = new Map((opts.members ?? [member(500)]).map((m) => [m.idMember, m]));
  const links = opts.links ?? [];
  return {
    findUser: async (id) => (users.has(id) ? { id, username: `u${id}`, status: true } : null),
    findMember: async (id) => {
      if (opts.forumDown) throw new Error("ECONNREFUSED");
      return members.get(id) ?? null;
    },
    links: {
      findByMember: async (id) => links.find((l) => l.forumMemberId === id) ?? null,
      findByUsers: async (ids) => new Map(links.filter((l) => ids.includes(l.appUserId)).map((l) => [l.appUserId, l])),
    },
  };
};

const rejectsWith = async (p: Promise<unknown>, reason: string) => {
  await assert.rejects(p, (e: any) => {
    assert.ok(e instanceof ForumLinkError, String(e));
    assert.equal(e.reason, reason);
    return true;
  });
};

describe("forumLink - vínculo manual", () => {
  it("vincula cuenta existente con miembro activo y libre (guarda date_registered)", async () => {
    const r = await checkManualLink(deps(), "10", 500);
    assert.deepEqual(r.link, { appUserId: 10, forumMemberId: 500, forumRegisteredAt: T0 });
  });

  it("rechaza ids inválidos o con inyección", async () => {
    for (const bad of ["1 OR 1=1", "1;DROP TABLE x", "-1", "0", "1.5", "1e3", "", null, undefined, {}, [1], "99999999999"]) {
      assert.throws(() => parseIds(bad, 500), (e: any) => e.reason === "bad-app-user-id", String(bad));
      assert.throws(() => parseIds(10, bad), (e: any) => e.reason === "bad-member-id", String(bad));
    }
  });

  it("rechaza cuenta o miembro inexistentes", async () => {
    await rejectsWith(checkManualLink(deps(), 11, 500), "user-not-found");
    await rejectsWith(checkManualLink(deps(), 10, 501), "member-not-found");
  });

  it("rechaza miembro sin activar, baneado por activación o sin dato de activación", async () => {
    for (const isActivated of [0, 2, 11, undefined]) {
      await rejectsWith(checkManualLink(deps({ members: [member(500, { isActivated })] }), 10, 500), "member-inactive");
    }
  });

  it("rechaza miembro sin date_registered (no se podría detectar un id reusado)", async () => {
    await rejectsWith(checkManualLink(deps({ members: [member(500, { registeredAt: 0 })] }), 10, 500), "member-not-found");
  });

  it("rechaza si la cuenta o el miembro ya tienen vínculo", async () => {
    const taken = { appUserId: 10, forumMemberId: 777, forumRegisteredAt: T0 };
    await rejectsWith(checkManualLink(deps({ links: [taken] }), 10, 500), "user-already-linked");
    const other = { appUserId: 99, forumMemberId: 500, forumRegisteredAt: T0 };
    await rejectsWith(checkManualLink(deps({ links: [other] }), 10, 500), "member-already-linked");
  });

  it("base del foro caída: 503, no vincula a ciegas", async () => {
    await rejectsWith(checkManualLink(deps({ forumDown: true }), 10, 500), "forum-unavailable");
    const e = new ForumLinkError("forum-unavailable");
    assert.equal(e.status, 503);
  });

  it("enmascara emails", () => {
    assert.equal(maskEmail("juan.perez@gmail.com"), "j***@g***.com");
    assert.equal(maskEmail("a@b.co"), "a***@b***.co");
    assert.equal(maskEmail("raro@localhost"), "r***@***");
    assert.equal(maskEmail("x@y.<script>"), "x***@y***");
    assert.equal(maskEmail("sin-arroba"), "***");
    assert.equal(maskEmail(""), "");
    assert.equal(maskEmail(null), "");
  });

  it("la vista del miembro no lleva el email completo", () => {
    const v = forumMemberView(member(5, { email: "secreto@empresa.com", memberName: "<img src=x onerror=1>" }));
    assert.equal(v.emailMasked, "s***@e***.com");
    assert.ok(!JSON.stringify(v).includes("secreto@empresa.com"));
    assert.equal(v.registeredAt, new Date(T0 * 1000).toISOString());
    assert.equal(v.active, true);
    // El nombre va tal cual (el panel lo muestra como texto, nunca como HTML).
    assert.equal(v.memberName, "<img src=x onerror=1>");
  });
});

describe("forumLink - cache del resolver", () => {
  it("forgetForumMember olvida la cuenta resuelta (desvincular no tarda 60 s)", async () => {
    let link: ForumLink | null = { appUserId: 10, forumMemberId: 500, forumRegisteredAt: T0 };
    const resolver = ForumAccountResolver({
      users: {
        getById: async (id: string) => ({ id: Number(id), status: true, createdAt: new Date(T0 * 1000) }),
        getOneByEmailIgnoreCase: async () => null,
        getOneByUsernameIgnoreCase: async () => null,
      },
      links: {
        findByMember: async () => link,
        findByUsers: async () => new Map(),
        create: async () => true,
        findDetailsByUser: async () => null,
        remove: async () => true,
      },
      findMember: async (id) => member(id),
      otherMemberMatches: async () => false,
      log: () => {},
    });
    const identity = { idMember: 500, email: "", memberName: "" };
    assert.deepEqual(await resolver.resolve(identity, null), { userId: "10" });
    link = null;
    // Sin olvidar, el resultado positivo sigue en cache.
    assert.deepEqual(await resolver.resolve(identity, null), { userId: "10" });
    forgetForumMember(500);
    const after = await resolver.resolve(identity, null);
    assert.equal(after.userId, null);
  });
});
