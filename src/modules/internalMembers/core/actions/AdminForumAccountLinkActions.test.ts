import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { AdminForumAccountLinkActions, AdminForumLinkDeps } from "./AdminForumAccountLinkActions.js";
import type { ForumLink, ForumMember } from "../../../forumLink/core/forumLinkPolicy.js";
import { ForumLinkError } from "../../../forumLink/core/manualForumLink.js";
import { requireAdminRole } from "../../../../middlewares/RequireAdminRole.js";
import { requirePanelAccess } from "../../../../middlewares/RequirePanelAccess.js";
import { panelMayAccess } from "../../../../middlewares/panelRoutePermissions.js";
import getAdminMemberRoutes from "../../infrastructure/routes/AdminMemberRoutes.js";

const T0 = 1_700_000_000;
const member = (idMember: number, patch: Partial<ForumMember> = {}): ForumMember => ({
  idMember,
  memberName: `m${idMember}`,
  email: `m${idMember}@mail.com`,
  registeredAt: T0,
  isActivated: 1,
  ...patch,
});

/** Entorno en memoria: tabla de vínculos con índices únicos, InternalMembers y auditoría. */
const world = (opts: { members?: ForumMember[]; links?: ForumLink[]; raceOnCreate?: boolean } = {}) => {
  const links: Array<ForumLink & { linkedVia: string }> = (opts.links ?? []).map((l) => ({ ...l, linkedVia: "login" }));
  const members = new Map((opts.members ?? [member(500)]).map((m) => [m.idMember, m]));
  const internal = new Map<number, any>();
  const audits: any[] = [];
  const forgotten: number[] = [];
  let pending: Array<() => void> = [];
  let nextId = 1;
  const deps: AdminForumLinkDeps = {
    findUser: async (id) => ([10, 11].includes(id) ? { id, username: `u${id}`, status: true } : null),
    findMember: async (id) => members.get(id) ?? null,
    links: {
      findByMember: async (id) => links.find((l) => l.forumMemberId === id) ?? null,
      findByUsers: async (ids) => new Map(links.filter((l) => ids.includes(l.appUserId)).map((l) => [l.appUserId, l])),
      findDetailsByUser: async (id) => {
        const l = links.find((x) => x.appUserId === id);
        return l ? { ...l, createdAt: null } : null;
      },
      create: async (link, linkedVia) => {
        if (opts.raceOnCreate) return false; // otro pedido ganó el índice único
        if (links.some((l) => l.appUserId === link.appUserId || l.forumMemberId === link.forumMemberId)) return false;
        pending.push(() => links.push({ ...link, linkedVia }));
        return true;
      },
      remove: async (appUserId, forumMemberId) => {
        const i = links.findIndex((l) => l.appUserId === appUserId && l.forumMemberId === forumMemberId);
        if (i < 0) return false;
        pending.push(() => links.splice(links.indexOf(links.find((l) => l.appUserId === appUserId)!), 1));
        return true;
      },
    },
    internalMembers: {
      createForAppUserId: async (appUserId) => {
        const row = { id: nextId++, appUserId, forumUserId: null };
        internal.set(appUserId, row);
        return row as any;
      },
      findByAppUserId: async (appUserId) => internal.get(appUserId) ?? null,
      findByForumUserId: async (f) => [...internal.values()].find((r) => r.forumUserId === f) ?? null,
      findByPreapprovalId: async () => null,
      updateByAppUserId: async (appUserId, patch) => {
        Object.assign(internal.get(appUserId) ?? {}, patch);
      },
      appendAudit: async (input) => {
        pending.push(() => audits.push(input));
      },
    },
    // Transacción simulada: lo pendiente se aplica solo si fn resuelve.
    inTransaction: async (fn) => {
      pending = [];
      try {
        const r = await fn({} as any);
        pending.forEach((apply) => apply());
        return r;
      } finally {
        pending = [];
      }
    },
    forget: (id) => forgotten.push(id),
  };
  return { deps, links, internal, audits, forgotten, actions: AdminForumAccountLinkActions(deps) };
};

const rejectsWith = (p: Promise<unknown>, reason: string, status?: number) =>
  assert.rejects(p, (e: any) => {
    assert.ok(e instanceof ForumLinkError, String(e));
    assert.equal(e.reason, reason);
    if (status) assert.equal(e.status, status);
    return true;
  });

describe("panel - vincular cuenta de la app con el foro", () => {
  it("vincula con linkedVia admin, audita quién fue y olvida el cache", async () => {
    const w = world();
    const r = await w.actions.link("10", { forumMemberId: "500" }, 7);
    assert.deepEqual(
      w.links.map((l) => [l.appUserId, l.forumMemberId, l.linkedVia]),
      [[10, 500, "admin"]],
    );
    assert.equal(w.audits.length, 1);
    assert.equal(w.audits[0].adminUserId, 7);
    assert.equal(w.audits[0].action, "forum_account_link");
    assert.deepEqual(w.audits[0].payloadJson, {
      appUserId: 10,
      forumMemberId: 500,
      forumRegisteredAt: T0,
      linkedVia: "admin",
    });
    assert.deepEqual(w.forgotten, [500]);
    assert.equal(w.internal.get(10).forumUserId, "500");
    assert.equal(w.internal.get(10).forumStatus, "linked");
    assert.equal(r.link?.forumMemberId, 500);
    assert.equal(r.link?.member?.emailMasked, "m***@m***.com");
    assert.ok(!JSON.stringify(r).includes("m500@mail.com"), "no filtra el email del foro");
  });

  it("limpia un vínculo v1 (InternalMembers) viejo de otra cuenta con ese id del foro", async () => {
    const w = world();
    await w.deps.internalMembers.createForAppUserId(11);
    await w.deps.internalMembers.updateByAppUserId(11, { forumUserId: "500" });
    await w.actions.link(10, { forumMemberId: 500 }, 7);
    assert.equal(w.internal.get(11).forumUserId, null);
    assert.equal(w.audits[0].payloadJson.clearedLegacyAppUserId, 11);
  });

  it("ataques: ids inválidos o con inyección, sin body, body array", async () => {
    const w = world();
    for (const bad of ["10 OR 1=1", "10;--", "-10", "0x0A", "abc", "", "1".repeat(20)]) {
      await rejectsWith(w.actions.link(bad, { forumMemberId: 500 }, 7), "bad-app-user-id", 400);
      await rejectsWith(w.actions.link(10, { forumMemberId: bad }, 7), "bad-member-id", 400);
    }
    await rejectsWith(w.actions.link(10, undefined, 7), "bad-member-id");
    await rejectsWith(w.actions.link(10, [500], 7), "bad-member-id");
    await rejectsWith(w.actions.link(10, { forumMemberId: { $gt: 0 } }, 7), "bad-member-id");
    assert.equal(w.links.length, 0);
    assert.equal(w.audits.length, 0);
  });

  it("ataques: miembro inactivo, cuenta o miembro inexistentes", async () => {
    const w = world({ members: [member(500, { isActivated: 0 })] });
    await rejectsWith(w.actions.link(10, { forumMemberId: 500 }, 7), "member-inactive", 409);
    await rejectsWith(w.actions.link(99, { forumMemberId: 500 }, 7), "user-not-found", 404);
    await rejectsWith(w.actions.link(10, { forumMemberId: 501 }, 7), "member-not-found", 404);
    assert.equal(w.links.length, 0);
  });

  it("ataques: robar un miembro ya vinculado o re-vincular una cuenta ya vinculada", async () => {
    const w = world({
      members: [member(500), member(600)],
      links: [{ appUserId: 11, forumMemberId: 500, forumRegisteredAt: T0 }],
    });
    await rejectsWith(w.actions.link(10, { forumMemberId: 500 }, 7), "member-already-linked", 409);
    await rejectsWith(w.actions.link(11, { forumMemberId: 600 }, 7), "user-already-linked", 409);
    assert.equal(w.links.length, 1);
    assert.equal(w.audits.length, 0);
  });

  it("carrera con el índice único: no audita ni deja nada a medias", async () => {
    const w = world({ raceOnCreate: true });
    await rejectsWith(w.actions.link(10, { forumMemberId: 500 }, 7), "link-changed", 409);
    assert.equal(w.links.length, 0);
    assert.equal(w.audits.length, 0);
    assert.deepEqual(w.forgotten, []);
  });

  it("desvincula solo el vínculo que el admin está viendo, con auditoría", async () => {
    const w = world({ links: [{ appUserId: 10, forumMemberId: 500, forumRegisteredAt: T0 }] });
    await w.deps.internalMembers.createForAppUserId(10);
    await w.deps.internalMembers.updateByAppUserId(10, { forumUserId: "500" });
    await rejectsWith(w.actions.unlink(10, { forumMemberId: 501 }, 7), "link-changed", 409);
    await rejectsWith(w.actions.unlink(11, { forumMemberId: 500 }, 7), "not-linked", 404);
    await rejectsWith(w.actions.unlink("10 OR 1=1", { forumMemberId: 500 }, 7), "bad-app-user-id", 400);
    assert.equal(w.links.length, 1);
    const r = await w.actions.unlink("10", { forumMemberId: "500" }, 8);
    assert.equal(r.link, null);
    assert.equal(w.links.length, 0);
    assert.equal(w.internal.get(10).forumUserId, null);
    assert.equal(w.audits.length, 1);
    assert.equal(w.audits[0].action, "forum_account_unlink");
    assert.equal(w.audits[0].adminUserId, 8);
    assert.deepEqual(w.forgotten, [500]);
  });

  it("vista previa del miembro: email enmascarado y a qué cuenta está vinculado", async () => {
    const w = world({ links: [{ appUserId: 11, forumMemberId: 500, forumRegisteredAt: T0 }] });
    const p = await w.actions.previewMember("500");
    assert.equal(p.linkedAppUserId, 11);
    assert.equal(p.member.emailMasked, "m***@m***.com");
    assert.ok(!JSON.stringify(p).includes("@mail.com"));
    await rejectsWith(w.actions.previewMember("500 UNION SELECT"), "bad-member-id", 400);
  });

  it("estado: detecta un id_member reusado y la base del foro caída", async () => {
    const w = world({
      members: [member(500, { registeredAt: T0 + 999 })],
      links: [{ appUserId: 10, forumMemberId: 500, forumRegisteredAt: T0 }],
    });
    assert.equal((await w.actions.status(10)).link?.reusedMemberId, true);
    w.deps.findMember = async () => {
      throw new Error("down");
    };
    const down = AdminForumAccountLinkActions(w.deps);
    const s = await down.status(10);
    assert.equal(s.link?.forumUnavailable, true);
    assert.equal(s.link?.member, null);
  });
});

describe("panel - autorización de las rutas del vínculo", () => {
  const run = (auth: any) => {
    const out: any = { code: 200, nextCalled: false };
    const res: any = {
      status: (c: number) => ((out.code = c), res),
      json: () => res,
    };
    requireAdminRole({ auth } as any, res, () => (out.nextCalled = true));
    return out;
  };

  it("solo pasa un usuario del panel con rol admin", () => {
    assert.equal(run(undefined).code, 401);
    assert.equal(run({ id: "1", isAdmin: false, isDashboardUser: false }).code, 403); // usuario de la app
    assert.equal(run({ id: "1", isAdmin: true, isDashboardUser: true, role: "editor" }).code, 403);
    assert.equal(run({ id: "1", isAdmin: true, role: "admin" }).code, 403); // sin isDashboardUser
    assert.equal(run({ id: "1", isAdmin: true, isDashboardUser: true, role: "admin" }).nextCalled, true);
  });

  it("forum-link y forum-members: Admin o el permiso alta-miembro (Editor no)", () => {
    const paths: Array<[string, string]> = [
      ["GET", "/api/v1/admin/members/forum-members/5"],
      ["GET", "/api/v1/admin/members/by-app-user/10/forum-link"],
      ["POST", "/api/v1/admin/members/by-app-user/10/forum-link"],
      ["DELETE", "/api/v1/admin/members/by-app-user/10/forum-link"],
    ];
    for (const [m, p] of paths) {
      assert.equal(panelMayAccess({ isDashboardUser: true, role: "admin" }, m, p), true, p);
      assert.equal(panelMayAccess({ isDashboardUser: true, role: "editor" }, m, p), false, p);
      assert.equal(panelMayAccess({ isDashboardUser: true, role: "editor", permisos: ["alta-miembro"] }, m, p), true, p);
      assert.equal(panelMayAccess({ isDashboardUser: false, role: "admin" }, m, p), false, p);
    }
  });

  it("las rutas forum-link y forum-members usan jwtValidator + requirePanelAccess", () => {
    const jwtValidator = (_req: any, _res: any, next: any) => next();
    const dm: any = { resolve: (name: string) => (name === "jwtValidator" ? jwtValidator : {}) };
    const router = getAdminMemberRoutes(dm) as express.Router;
    const routes = (router as any).stack.filter((l: any) => l.route).map((l: any) => l.route);
    const forum = routes.filter((r: any) => /forum-link|forum-members/.test(r.path));
    assert.equal(forum.length, 4);
    for (const r of forum) {
      const handlers = r.stack.map((s: any) => s.handle);
      assert.equal(handlers[0], jwtValidator, r.path);
      assert.equal(handlers[1], requirePanelAccess, r.path);
    }
    const methods = forum.map((r: any) => Object.keys(r.methods)[0] + " " + r.path).sort();
    assert.deepEqual(methods, [
      "delete /admin/members/by-app-user/:appUserId/forum-link",
      "get /admin/members/by-app-user/:appUserId/forum-link",
      "get /admin/members/forum-members/:idMember",
      "post /admin/members/by-app-user/:appUserId/forum-link",
    ]);
  });
});
