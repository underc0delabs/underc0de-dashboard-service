import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SaveUserAction } from "./SaveUserAction.js";

const build = () => {
  const saved: any[] = [];
  const repo: any = {
    save: async (user: any) => {
      saved.push(user);
      return { id: 1, ...user };
    },
    edit: async () => undefined,
    getById: async () => null,
  };
  const action = SaveUserAction(repo, { hash: (v: string) => `h:${v}`, compare: () => true } as any);
  return { action, saved };
};

const forumReq = (extra: Record<string, unknown> = {}) => ({
  auth: { isNewUser: true, email: "ana@foro.org", memberName: "ana", ...extra },
});

describe("SaveUserAction - alta mínima", () => {
  it("crea la cuenta solo con nombre y apellido", async () => {
    const { action, saved } = build();
    await action.execute({ username: "ana", name: " Ana ", lastname: "Pérez" } as any, forumReq());
    assert.equal(saved.length, 1);
    const user = saved[0];
    assert.equal(user.name, "Ana");
    assert.equal(user.lastname, "Pérez");
    assert.equal(user.birthday, null, "sin fecha no se inventa la del alta");
    assert.equal(user.country, null);
    assert.equal(user.province, null);
    assert.equal(user.phone, "");
    assert.equal(user.email, "ana@foro.org");
  });

  it("guarda país si viene (opcional)", async () => {
    const { action, saved } = build();
    await action.execute(
      { username: "ana", name: "Ana", lastname: "Pérez", country: "Argentina" } as any,
      forumReq(),
    );
    assert.equal(saved[0].country, "Argentina");
  });

  it("rechaza sin nombre o sin apellido con UC-USR-004", async () => {
    const { action, saved } = build();
    await assert.rejects(
      action.execute({ username: "ana", name: "Ana", lastname: " " } as any, forumReq()),
      (error: any) => error.code === "UC-USR-004" && error.status === 400,
    );
    assert.equal(saved.length, 0);
  });

  it("precarga el avatar del foro (del validador) y no acepta uno del body", async () => {
    const { action, saved } = build();
    await action.execute(
      {
        username: "ana",
        name: "Ana",
        lastname: "Pérez",
        avatar: "https://evil.example/track.png",
      } as any,
      forumReq({ forumAvatar: "https://underc0de.org/foro/avs/ana.png" }),
    );
    assert.equal(saved[0].avatar, "https://underc0de.org/foro/avs/ana.png");
  });

  it("descarta un avatar del foro que no es URL", async () => {
    const { action, saved } = build();
    await action.execute(
      { username: "ana", name: "Ana", lastname: "Pérez" } as any,
      forumReq({ forumAvatar: "Actors/brad.gif" }),
    );
    assert.equal(saved[0].avatar, null);
  });

  it("sigue aceptando el alta completa (versiones viejas de la app)", async () => {
    const { action, saved } = build();
    await action.execute(
      {
        username: "ana",
        name: "Ana",
        lastname: "Pérez",
        phone: "1122334455",
        birthday: "10/05/1990",
        country: "Argentina",
        province: "Córdoba",
      } as any,
      forumReq(),
    );
    assert.equal(saved[0].phone, "1122334455");
    assert.equal(saved[0].province, "Córdoba");
    assert.equal((saved[0].birthday as Date).getFullYear(), 1990);
  });
});

describe("SaveUserAction - identidad del foro", () => {
  it("alta con token del foro: el username es el del foro, no el del body", async () => {
    const { action, saved } = build();
    await action.execute({ username: "victima", name: "Ana", lastname: "P" } as any, forumReq());
    assert.equal(saved[0].username, "ana");
  });

  it("edición de la propia cuenta: no cambia el email", async () => {
    const edits: any[] = [];
    const repo: any = { edit: async (p: any) => edits.push(p), getById: async () => ({ id: 5 }) };
    const action = SaveUserAction(repo, { hash: (v: string) => v, compare: () => true } as any);
    await action.execute({ name: "Ana", email: "otra@x.com" } as any, { auth: { id: "5" } });
    assert.equal("email" in edits[0], false);
  });
});
