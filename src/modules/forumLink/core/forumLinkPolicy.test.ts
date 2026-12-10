import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AppUserCandidate,
  backfillChoice,
  decideForumLink,
  ForumMember,
  LINK_GRACE_SECONDS,
  memberPredatesUser,
  validMemberId,
} from "./forumLinkPolicy.js";

const T0 = 1_700_000_000;
const user = (id: number, patch: Partial<AppUserCandidate> = {}): AppUserCandidate => ({
  id,
  username: `user${id}`,
  email: `user${id}@x.com`,
  status: true,
  createdAtMs: T0 * 1000,
  ...patch,
});
const member = (idMember: number, patch: Partial<ForumMember> = {}): ForumMember => ({
  idMember,
  memberName: `user${idMember}`,
  email: `user${idMember}@x.com`,
  registeredAt: T0 - 86_400,
  ...patch,
});

describe("forumLink - política", () => {
  it("validMemberId: solo enteros positivos", () => {
    assert.equal(validMemberId(5), 5);
    assert.equal(validMemberId("12"), 12);
    for (const bad of [0, -1, 1.5, "1e3", "", null, undefined, "abc", "12345678901"]) {
      assert.equal(validMemberId(bad), null, String(bad));
    }
  });

  it("memberPredatesUser: con margen de una hora, sin fechas no hay vínculo", () => {
    assert.equal(memberPredatesUser(member(1, { registeredAt: T0 + LINK_GRACE_SECONDS }), user(1)), true);
    assert.equal(memberPredatesUser(member(1, { registeredAt: T0 + LINK_GRACE_SECONDS + 1 }), user(1)), false);
    assert.equal(memberPredatesUser(member(1, { registeredAt: 0 }), user(1)), false);
    assert.equal(memberPredatesUser(member(1), user(1, { createdAtMs: 0 })), false);
  });

  it("vínculo existente: entra a esa cuenta; id reusado o miembro borrado: no", () => {
    const link = { appUserId: 7, forumMemberId: 1, forumRegisteredAt: T0 - 86_400 };
    const base = { memberId: 1, memberLink: link, candidates: [], linkOfUser: new Map() };
    assert.deepEqual(decideForumLink({ ...base, member: member(1) }), { kind: "linked", appUserId: 7 });
    // Base del foro caída: se confía en el vínculo.
    assert.deepEqual(decideForumLink({ ...base, member: undefined }), { kind: "linked", appUserId: 7 });
    assert.deepEqual(decideForumLink({ ...base, member: member(1, { registeredAt: T0 }) }), {
      kind: "none",
      reason: "reused-member-id",
    });
    assert.deepEqual(decideForumLink({ ...base, member: null }), { kind: "none", reason: "member-gone" });
  });

  it("sin vínculo: primera candidata que coincide, activa, libre y posterior al miembro", () => {
    const m = member(1, { memberName: "ana", email: "ana@x.com" });
    const decide = (candidates: AppUserCandidate[], linked: number[] = []) =>
      decideForumLink({
        memberId: 1,
        member: m,
        memberLink: null,
        candidates,
        linkOfUser: new Map(linked.map((id) => [id, { appUserId: id, forumMemberId: 99, forumRegisteredAt: 1 }])),
      });
    assert.deepEqual(decide([user(5, { username: "ANA" })]), { kind: "link", appUserId: 5 });
    assert.deepEqual(decide([user(5, { email: "Ana@X.com" })]), { kind: "link", appUserId: 5 });
    // No coincide ni nombre ni email (por ejemplo, X-User-Id de otra persona).
    assert.deepEqual(decide([user(5)]), { kind: "none", reason: "no-candidate" });
    assert.deepEqual(decide([user(5, { username: "ana", status: false })]), { kind: "none", reason: "no-candidate" });
    assert.deepEqual(decide([user(5, { username: "ana" })], [5]), { kind: "none", reason: "candidate-linked-elsewhere" });
    // Miembro posterior a la cuenta: con solo el nombre o solo el email, no; con los dos, sí.
    const older = (T0 - 10 * 86_400) * 1000;
    assert.deepEqual(decide([user(5, { username: "ana", createdAtMs: older })]), {
      kind: "none",
      reason: "member-newer-than-account",
    });
    assert.deepEqual(decide([user(5, { email: "ana@x.com", createdAtMs: older })]), {
      kind: "none",
      reason: "member-newer-than-account",
    });
    // Ni con los dos: en el login un miembro posterior nunca se vincula.
    assert.deepEqual(decide([user(5, { username: "Ana", email: "ANA@x.com", createdAtMs: older })]), {
      kind: "none",
      reason: "member-newer-than-account",
    });
    // Si la primera no sirve, prueba la siguiente.
    assert.deepEqual(decide([user(5, { username: "ana" }), user(6, { email: "ana@x.com" })], [5]), {
      kind: "link",
      appUserId: 6,
    });
  });

  it("ambigua o miembro inactivo: no se vincula; vínculo con miembro inactivo: no entra", () => {
    const m = member(1, { memberName: "ana", email: "ana@x.com" });
    const base = { memberId: 1, memberLink: null, linkOfUser: new Map() };
    assert.deepEqual(
      decideForumLink({ ...base, member: m, candidates: [user(5, { username: "ana" })], otherMemberMatches: new Set([5]) }),
      { kind: "none", reason: "ambiguous" },
    );
    assert.deepEqual(
      decideForumLink({ ...base, member: { ...m, isActivated: 3 }, candidates: [user(5, { username: "ana" })] }),
      { kind: "none", reason: "member-inactive" },
    );
    assert.deepEqual(
      decideForumLink({ ...base, member: { ...m, isActivated: 1 }, candidates: [user(5, { username: "ana" })] }),
      { kind: "link", appUserId: 5 },
    );
    const link = { appUserId: 5, forumMemberId: 1, forumRegisteredAt: m.registeredAt };
    assert.deepEqual(
      decideForumLink({ ...base, memberLink: link, member: { ...m, isActivated: 11 }, candidates: [] }),
      { kind: "none", reason: "member-inactive" },
    );
  });

  it("sin vínculo y sin datos del foro: no se vincula", () => {
    for (const m of [null, undefined, member(2)]) {
      assert.deepEqual(
        decideForumLink({ memberId: 1, member: m, memberLink: null, candidates: [user(1)], linkOfUser: new Map() }),
        { kind: "none", reason: "forum-unavailable" },
      );
    }
    assert.deepEqual(
      decideForumLink({ memberId: null, member: member(1), memberLink: null, candidates: [user(1)], linkOfUser: new Map() }),
      { kind: "none", reason: "bad-member-id" },
    );
  });

  it("backfill: un solo miembro anterior a la cuenta; si no, queda para el login", () => {
    const u = user(1);
    const old = member(10, { registeredAt: T0 - 86_400 });
    const old2 = member(11, { registeredAt: T0 - 2 * 86_400 });
    const fresh = member(12, { registeredAt: T0 + 10 * 86_400 });
    assert.deepEqual(backfillChoice(u, old, old), { member: old });
    assert.deepEqual(backfillChoice(u, old, null), { member: old });
    assert.deepEqual(backfillChoice(u, null, old), { member: old });
    assert.deepEqual(backfillChoice(u, old, fresh), { member: old });
    assert.deepEqual(backfillChoice(u, old, old2), { member: null, reason: "ambiguous" });
    assert.deepEqual(backfillChoice(u, fresh, null), { member: null, reason: "member-newer" });
    // Posterior pero con username y email de la cuenta (alta desde el panel): sí.
    const freshFull = member(13, { memberName: "user1", email: "user1@x.com", registeredAt: T0 + 86_400 });
    assert.deepEqual(backfillChoice(u, freshFull, freshFull), { member: freshFull });
    assert.deepEqual(backfillChoice(u, null, null), { member: null, reason: "none" });
  });
});
