import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SocialLoginAction, ISocialLoginDeps } from "./SocialLoginAction.js";
import { suggestForumUsername, VerifiedSocialIdentity } from "../domain/socialAuth.js";
import type { ForumMemberRow } from "../../../../helpers/forumSmfDb.js";

const member = (over: Partial<ForumMemberRow> = {}): ForumMemberRow => ({
  idMember: 77,
  memberName: "ana_h4x",
  realName: "ana_h4x",
  email: "ana@gmail.com",
  isActivated: 1,
  avatar: "https://underc0de.org/foro/avs/ana.png",
  ...over,
});

const identity = (over: Partial<VerifiedSocialIdentity> = {}): VerifiedSocialIdentity => ({
  provider: "google",
  subject: "g-1",
  email: "Ana@Gmail.com",
  emailVerified: true,
  givenName: "Ana",
  familyName: "Pérez",
  picture: "https://lh3.googleusercontent.com/a/pic",
  ...over,
});

const build = (opts: {
  id?: VerifiedSocialIdentity;
  forum?: ForumMemberRow | null | Error;
  banned?: boolean;
  appUser?: any;
  enabled?: boolean;
} = {}) => {
  const created: any[] = [];
  const edits: any[] = [];
  const deps: ISocialLoginDeps = {
    verifiers: { google: { verify: async () => opts.id ?? identity() } },
    isEnabled: () => opts.enabled ?? true,
    forumMembers: {
      findByEmail: async () => {
        if (opts.forum instanceof Error) throw opts.forum;
        return opts.forum === undefined ? member() : opts.forum;
      },
      isBanned: async () => opts.banned ?? false,
    },
    issueForumToken: async (m) => `forum-token-${m.idMember}`,
    userRepository: {
      getOneByEmailIgnoreCase: async () => opts.appUser ?? null,
      getOneByUsernameIgnoreCase: async () => null,
      edit: async (data: any, id: string) => {
        edits.push({ data, id });
      },
    } as any,
    saveUser: {
      execute: async (body: any, req: any) => {
        const row = { id: 5, ...body, avatar: req.auth.forumAvatar };
        created.push({ body, req });
        return row;
      },
    },
  };
  return { action: SocialLoginAction(deps), created, edits };
};

const run = (action: ReturnType<typeof build>["action"], extra: any = {}) =>
  action.execute({ provider: "google", idToken: "tok", ...extra });

describe("SocialLoginAction", () => {
  it("con cuenta del foro emite el token del foro y crea la cuenta de la app al toque", async () => {
    const { action, created } = build();
    const result = await run(action);
    assert.equal(result.token, "forum-token-77");
    assert.equal(result.memberName, "ana_h4x");
    assert.equal(result.email, "ana@gmail.com");
    assert.equal(result.appUserCreated, true);
    assert.equal(result.appUser?.profileComplete, false);
    assert.equal(created[0].body.username, "ana_h4x");
    assert.equal(created[0].body.idNumber, "77");
    // El avatar del foro gana al de Google.
    assert.equal(created[0].req.auth.forumAvatar, "https://underc0de.org/foro/avs/ana.png");
  });

  it("sin avatar en el foro usa la foto del proveedor", async () => {
    const { action, created } = build({ forum: member({ avatar: "" }) });
    await run(action);
    assert.equal(created[0].req.auth.forumAvatar, "https://lh3.googleusercontent.com/a/pic");
  });

  it("sin nombre (Apple después del primer ingreso) no crea la cuenta: la app pide el alta mínima", async () => {
    const { action, created } = build({ id: identity({ givenName: null, familyName: null }) });
    const result = await run(action);
    assert.equal(result.appUser, null);
    assert.equal(result.appUserCreated, false);
    assert.equal(created.length, 0);
  });

  it("usa el nombre que manda la app si el token no lo trae", async () => {
    const { action, created } = build({ id: identity({ givenName: null, familyName: null }) });
    await run(action, { givenName: "Ana", familyName: "Pérez" });
    assert.equal(created[0].body.name, "Ana");
  });

  it("cuenta de la app existente: no crea otra y precarga avatar solo si no tiene", async () => {
    const { action, created, edits } = build({ appUser: { id: 9, username: "ana_h4x", avatar: null } });
    const result = await run(action);
    assert.equal(created.length, 0);
    assert.equal(result.appUser?.id, 9);
    assert.deepEqual(edits, [{ data: { avatar: "https://underc0de.org/foro/avs/ana.png" }, id: "9" }]);

    const withAvatar = build({ appUser: { id: 9, username: "ana_h4x", avatar: "/uploads/avatars/x.png" } });
    await run(withAvatar.action);
    assert.equal(withAvatar.edits.length, 0);
  });

  it("sin cuenta del foro: 404 UC-SSO-004 con el prellenado del alta", async () => {
    const { action } = build({ forum: null });
    await assert.rejects(run(action), (error: any) => {
      assert.equal(error.code, "UC-SSO-004");
      assert.equal(error.status, 404);
      const { forumPassword, ...hint } = error.result;
      assert.match(forumPassword, /^[0-9a-f]{32}$/);
      assert.deepEqual(hint, {
        email: "ana@gmail.com",
        suggestedUsername: "ana",
        name: "Ana",
        lastname: "Pérez",
        avatar: "https://lh3.googleusercontent.com/a/pic",
      });
      return true;
    });
  });

  it("email sin verificar: 403 UC-SSO-003", async () => {
    const { action } = build({ id: identity({ emailVerified: false }) });
    await assert.rejects(run(action), (error: any) => error.code === "UC-SSO-003" && error.status === 403);
  });

  it("baneado o sin activar en el foro: 403 UC-SSO-005", async () => {
    await assert.rejects(run(build({ banned: true }).action), (e: any) => e.code === "UC-SSO-005");
    await assert.rejects(
      run(build({ forum: member({ isActivated: 0 }) }).action),
      (e: any) => e.code === "UC-SSO-005",
    );
  });

  it("proveedor apagado: 404 UC-SSO-001", async () => {
    await assert.rejects(run(build({ enabled: false }).action), (e: any) => e.code === "UC-SSO-001");
    await assert.rejects(
      build().action.execute({ provider: "apple", idToken: "x" }),
      (e: any) => e.code === "UC-SSO-001",
    );
  });

  it("base del foro caída: 503 UC-SSO-006", async () => {
    await assert.rejects(
      run(build({ forum: new Error("ECONNREFUSED") }).action),
      (e: any) => e.code === "UC-SSO-006" && e.status === 503,
    );
  });

  it("sin token: 400", async () => {
    await assert.rejects(run(build().action, { idToken: " " }), (e: any) => e.status === 400);
  });
});

describe("suggestForumUsername", () => {
  it("usa la parte local del email y respeta las reglas del foro", () => {
    assert.equal(suggestForumUsername("ana.perez+x@gmail.com"), "ana.perezx");
    assert.equal(suggestForumUsername("12345@gmail.com"), "u12345");
    assert.equal(suggestForumUsername("ab@gmail.com"), "abuser");
    assert.ok(suggestForumUsername(`${"a".repeat(40)}@gmail.com`).length <= 20);
  });

  it("con relay de Apple prefiere el nombre", () => {
    assert.equal(suggestForumUsername("x8k2j@privaterelay.appleid.com", "José"), "Jose");
    assert.equal(suggestForumUsername("x8k2j@privaterelay.appleid.com", null), "x8k2j");
  });
});
