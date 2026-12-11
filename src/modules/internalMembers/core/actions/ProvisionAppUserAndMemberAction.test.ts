import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ForumDuplicateException, ProvisionAppUserAndMemberAction } from "./ProvisionAppUserAndMemberAction.js";
import type { ForumMember } from "../../../forumLink/core/forumLinkPolicy.js";

const hash: any = { hash: (s: string) => `h:${s}` };
const repo: any = {};
const body = { username: "Neo", name: "Thomas", email: "Neo@Matrix.io" };

const forumMember = (patch: Partial<ForumMember> = {}): ForumMember => ({
  idMember: 42,
  memberName: "neo",
  email: "neo@matrix.io",
  registeredAt: 1_600_000_000,
  isActivated: 1,
  ...patch,
});

describe("alta desde el panel - aviso de duplicados en el foro", () => {
  it("si el username o el email existen en el foro, rechaza sin confirmación y muestra los miembros", async () => {
    let asked: string[] = [];
    const action = ProvisionAppUserAndMemberAction(hash, repo, async (u, e) => {
      asked = [u, e];
      return [forumMember(), forumMember({ idMember: 43, memberName: "otro", email: "neo@matrix.io" })];
    });
    await assert.rejects(action.execute({ ...body }, 1), (e: any) => {
      assert.ok(e instanceof ForumDuplicateException);
      assert.equal(e.status, 409);
      assert.equal(e.code, "UC-ADM-001");
      assert.equal(e.forumCheck.checked, true);
      assert.deepEqual(
        e.forumCheck.matches.map((m: any) => [m.idMember, m.memberName, m.emailMasked]),
        [
          [42, "neo", "n***@m***.io"],
          [43, "otro", "n***@m***.io"],
        ],
      );
      assert.ok(!JSON.stringify(e.forumCheck).includes("neo@matrix.io"), "email enmascarado");
      return true;
    });
    assert.deepEqual(asked, ["Neo", "neo@matrix.io"]);
  });

  it("solo confirmForumDuplicate === true cuenta como confirmación", async () => {
    const action = ProvisionAppUserAndMemberAction(hash, repo, async () => [forumMember()]);
    for (const confirm of ["true", 1, "1", {}, [true], null]) {
      await assert.rejects(
        action.execute({ ...body, confirmForumDuplicate: confirm as any }, 1),
        ForumDuplicateException,
        String(confirm),
      );
    }
  });

  it("si no se puede consultar el foro, también pide confirmación (no asume que no hay duplicados)", async () => {
    const action = ProvisionAppUserAndMemberAction(hash, repo, async () => {
      throw new Error("ETIMEDOUT");
    });
    await assert.rejects(action.execute({ ...body }, 1), (e: any) => {
      assert.ok(e instanceof ForumDuplicateException);
      assert.equal(e.forumCheck.checked, false);
      return true;
    });
  });
});
