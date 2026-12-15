import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SocialLoginAction, ISocialLoginDeps } from "./SocialLoginAction.js";
import { suggestForumUsername, VerifiedSocialIdentity } from "../domain/socialAuth.js";
import { ForumEmailAmbiguousError, type ForumMemberRow } from "../../../../helpers/forumSmfDb.js";

const member = (over: Partial<ForumMemberRow> = {}): ForumMemberRow => ({
  idMember: 77,
  memberName: "ana_h4x",
  realName: "ana_h4x",
  email: "ana@gmail.com",
  isActivated: 1,
  avatar: "https://underc0de.org/foro/avs/ana.png",
  registeredAt: 1_600_000_000,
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

type BuildOpts = {
  id?: VerifiedSocialIdentity;
  forum?: ForumMemberRow | null | Error;
  byId?: ForumMemberRow | null;
  verification?: { email: string; verified: boolean } | null | Error;
  link?: { forumMemberId: number; forumRegisteredAt?: number } | null;
  session?: { idMember: number } | null;
  banned?: boolean;
  appUser?: any;
  enabled?: boolean;
  trustSince?: number | null;
};

const build = (opts: BuildOpts = {}) => {
  const created: any[] = [];
  const edits: any[] = [];
  const links: any[] = [];
  const touches: any[] = [];
  const sessionsChecked: string[] = [];
  const lookups: string[] = [];
  const deps: ISocialLoginDeps = {
    verifiers: {
      google: { verify: async () => opts.id ?? identity() },
      apple: { verify: async () => opts.id ?? identity({ provider: "apple" }) },
    },
    isEnabled: () => opts.enabled ?? true,
    forumMembers: {
      findByEmail: async () => {
        if (opts.forum instanceof Error) throw opts.forum;
        return opts.forum === undefined ? member() : opts.forum;
      },
      findById: async (id) => (opts.byId === undefined ? member({ idMember: id }) : opts.byId),
      emailVerification: async () => {
        if (opts.verification instanceof Error) throw opts.verification;
        // Por defecto: cuenta creada desde el login social (email probado).
        return opts.verification === undefined
          ? { email: "ana@gmail.com", verified: true }
          : opts.verification;
      },
      isBanned: async () => opts.banned ?? false,
    },
    identities: {
      findBySubject: async (provider, subject) =>
        opts.link
          ? { provider, subject, email: null, forumRegisteredAt: 1_600_000_000, ...opts.link }
          : null,
      link: async (input) => {
        links.push(input);
      },
      touch: async (provider, subject) => {
        touches.push({ provider, subject });
      },
    },
    verifyForumSession: (token) => {
      sessionsChecked.push(token);
      return opts.session === undefined ? null : opts.session;
    },
    issueForumToken: async (m) => `forum-token-${m.idMember}`,
    issueRegistrationProof: ({ email, provider }) => `proof:${provider}:${email}`,
    trustForumEmailsSince: opts.trustSince ?? null,
    userRepository: {
      getOneByEmailIgnoreCase: async (email: string) => {
        lookups.push(email);
        return opts.appUser ?? null;
      },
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
  return { action: SocialLoginAction(deps), created, edits, links, touches, sessionsChecked, lookups };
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

  it("Apple: usa el nombre que manda la app (Apple no lo pone en el token), saneado", async () => {
    const { action, created } = build({
      id: identity({ provider: "apple", givenName: null, familyName: null, picture: null }),
    });
    await action.execute({
      provider: "apple",
      idToken: "t",
      nonce: "n",
      givenName: "Ana<b>",
      familyName: "Pérez",
    });
    assert.equal(created[0].body.name, "Anab");
    assert.equal(created[0].body.lastname, "Pérez");
  });

  it("Google: ignora el nombre que manda la app si el token no lo trae", async () => {
    const { action, created } = build({ id: identity({ givenName: null, familyName: null }) });
    await run(action, { givenName: "Otro", familyName: "Nombre" });
    assert.equal(created.length, 0);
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
      const { forumPassword, registrationProof, ...hint } = error.result;
      assert.match(forumPassword, /^[0-9a-f]{32}$/);
      assert.equal(registrationProof, "proof:google:ana@gmail.com");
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

describe("SocialLoginAction: reglas de vínculo", () => {
  it("vínculo por email: cuenta creada con la prueba del login social", async () => {
    const { action, links } = build();
    const result = await run(action);
    assert.equal(result.linkedVia, "signup");
    assert.deepEqual(links, [
      {
        provider: "google",
        subject: "g-1",
        forumMemberId: 77,
        forumRegisteredAt: 1_600_000_000,
        email: "ana@gmail.com",
        linkedVia: "signup",
      },
    ]);
  });

  it("alta web / cuenta vieja (sin registro de api-foro): 409 UC-SSO-007, se vincula con contraseña", async () => {
    const { action, links } = build({ verification: null });
    await assert.rejects(run(action), (e: any) => e.code === "UC-SSO-007" && e.status === 409);
    assert.equal(links.length, 0);
    // Con la sesión de un login con contraseña recién hecho, sí.
    const withSession = build({ verification: null, session: { idMember: 77 } });
    const result = await run(withSession.action, { mode: "link", forumSession: "forum-jwt" });
    assert.equal(result.linkedVia, "password");
  });

  it("SSO_FORUM_EMAIL_VERIFIED_SINCE: altas web desde esa fecha cuentan como probadas; anteriores no", async () => {
    const after = build({ verification: null, trustSince: 1_599_000_000 });
    assert.equal((await run(after.action)).linkedVia, "email");
    const before = build({ verification: null, trustSince: 1_700_000_000 });
    await assert.rejects(run(before.action), (e: any) => e.code === "UC-SSO-007");
    // Un registro de api-foro sin verificar gana sobre la fecha.
    const apiUnverified = build({
      verification: { email: "ana@gmail.com", verified: false },
      trustSince: 1_599_000_000,
    });
    await assert.rejects(run(apiUnverified.action), (e: any) => e.code === "UC-SSO-007");
  });

  it("alta por api-foro SIN verificar: no entra por email (409 UC-SSO-007) ni vincula", async () => {
    const { action, links } = build({ verification: { email: "ana@gmail.com", verified: false } });
    await assert.rejects(run(action), (e: any) => e.code === "UC-SSO-007" && e.status === 409);
    assert.equal(links.length, 0);
  });

  it("alta por api-foro verificada para OTRO email (cambió el email después): no entra", async () => {
    const { action } = build({ verification: { email: "viejo@gmail.com", verified: true } });
    await assert.rejects(run(action), (e: any) => e.code === "UC-SSO-007");
  });

  it("alta por api-foro verificada con la prueba del login social: entra y vincula", async () => {
    const { action, links } = build({ verification: { email: "ANA@gmail.com", verified: true } });
    const result = await run(action);
    assert.equal(result.token, "forum-token-77");
    assert.equal(links[0].linkedVia, "signup");
  });

  it("sin poder leer el estado del email del foro: 503, no vincula a ciegas", async () => {
    const { action, links } = build({ verification: new Error("ER_NO_SUCH_TABLE") });
    await assert.rejects(run(action), (e: any) => e.code === "UC-SSO-006" && e.status === 503);
    assert.equal(links.length, 0);
  });

  it("dos miembros con el mismo email: no adivina (409 UC-SSO-007)", async () => {
    const { action } = build({ forum: new ForumEmailAmbiguousError() });
    await assert.rejects(run(action), (e: any) => e.code === "UC-SSO-007");
  });

  it("email del proveedor sin verificar: no busca por email aunque exista la cuenta", async () => {
    const { action, links } = build({ id: identity({ emailVerified: false }) });
    await assert.rejects(run(action), (e: any) => e.code === "UC-SSO-003");
    assert.equal(links.length, 0);
  });

  it("vínculo existente: entra por el sub aunque el email ya no coincida ni esté verificado", async () => {
    const { action, links, touches } = build({
      link: { forumMemberId: 90 },
      id: identity({ email: "relay@privaterelay.appleid.com", emailVerified: false }),
      forum: null,
    });
    const result = await run(action);
    assert.equal(result.idMember, 90);
    assert.equal(result.linkedVia, null);
    assert.equal(links.length, 0);
    assert.deepEqual(touches, [{ provider: "google", subject: "g-1" }]);
  });

  it("vínculo a un id de miembro reusado (otro date_registered): 403, no entra a la cuenta nueva", async () => {
    const { action } = build({ link: { forumMemberId: 90, forumRegisteredAt: 1_500_000_000 } });
    await assert.rejects(run(action), (e: any) => e.code === "UC-SSO-005");
  });

  it("vínculo existente a un miembro borrado o baneado: 403", async () => {
    await assert.rejects(run(build({ link: { forumMemberId: 90 }, byId: null }).action), (e: any) => e.code === "UC-SSO-005");
    await assert.rejects(run(build({ link: { forumMemberId: 90 }, banned: true }).action), (e: any) => e.code === "UC-SSO-005");
  });

  it("con sesión del foro recién hecha: vincula a ESE miembro aunque el email no coincida", async () => {
    const { action, links, sessionsChecked } = build({
      session: { idMember: 123 },
      verification: { email: "x@x.com", verified: false },
      id: identity({ email: "otra@gmail.com" }),
    });
    const result = await run(action, { mode: "link", forumSession: "forum-jwt" });
    assert.equal(result.idMember, 123);
    assert.deepEqual(sessionsChecked, ["forum-jwt"]);
    assert.equal(links[0].linkedVia, "password");
    assert.equal(links[0].forumMemberId, 123);
  });

  it("con sesión del foro inválida o vieja: 401 UC-SSO-009, no cae al email", async () => {
    const { action, links } = build({ session: null });
    await assert.rejects(
      run(action, { mode: "link", forumSession: "viejo" }),
      (e: any) => e.code === "UC-SSO-009" && e.status === 401,
    );
    assert.equal(links.length, 0);
  });

  it("modo link sin sesión: 401 UC-SSO-009, no entra por email ni por vínculo", async () => {
    const { action, links } = build({ link: { forumMemberId: 77 } });
    await assert.rejects(run(action, { mode: "link" }), (e: any) => e.code === "UC-SSO-009");
    assert.equal(links.length, 0);
  });

  it("login (sin modo link): ignora la sesión del foro aunque venga, no vincula de costado", async () => {
    const { action, links, sessionsChecked } = build({
      verification: null,
      session: { idMember: 123 },
    });
    await assert.rejects(
      run(action, { forumSession: "forum-jwt" }),
      (e: any) => e.code === "UC-SSO-007" && e.status === 409,
    );
    assert.equal(sessionsChecked.length, 0);
    assert.equal(links.length, 0);
    // Tampoco con mode "login" explícito.
    const explicit = build({ verification: null, session: { idMember: 123 } });
    await assert.rejects(run(explicit.action, { mode: "login", forumSession: "forum-jwt" }));
    assert.equal(explicit.sessionsChecked.length, 0);
  });

  it("modo link con la cuenta ya vinculada a OTRO miembro: 409 UC-SSO-010, no entra ni re-vincula", async () => {
    const { action, links } = build({ link: { forumMemberId: 90 }, session: { idMember: 123 } });
    await assert.rejects(
      run(action, { mode: "link", forumSession: "forum-jwt" }),
      (e: any) => e.code === "UC-SSO-010" && e.status === 409,
    );
    assert.equal(links.length, 0);
  });

  it("modo link con la cuenta ya vinculada al MISMO miembro: ok, sin re-vincular", async () => {
    const { action, links, touches } = build({ link: { forumMemberId: 90 }, session: { idMember: 90 } });
    const result = await run(action, { mode: "link", forumSession: "forum-jwt" });
    assert.equal(result.idMember, 90);
    assert.equal(result.linkedVia, null);
    assert.equal(links.length, 0);
    assert.equal(touches.length, 1);
  });

  it("login con vínculo existente: entra por el vínculo y no mira la sesión", async () => {
    const { action, sessionsChecked } = build({ link: { forumMemberId: 90 }, session: { idMember: 123 } });
    const result = await run(action, { forumSession: "forum-jwt" });
    assert.equal(result.idMember, 90);
    assert.equal(sessionsChecked.length, 0);
  });

  it("la cuenta de la app es la del email del foro, no la del email del proveedor", async () => {
    const { action, lookups } = build({
      session: { idMember: 123 },
      id: identity({ email: "otra@gmail.com" }),
      appUser: { id: 1, username: "ana_h4x", avatar: "a" },
    });
    const result = await run(action, { mode: "link", forumSession: "t" });
    assert.equal(result.email, "ana@gmail.com");
    assert.deepEqual(lookups, ["ana@gmail.com"]);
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
