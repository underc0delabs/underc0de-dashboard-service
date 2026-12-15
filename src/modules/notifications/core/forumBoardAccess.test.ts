import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  canMemberSeeBoard,
  ForumMemberAccess,
  isPublicBoard,
  linkedMembersByUser,
  memberGroupsOf,
  parseGroupList,
  toBoardAccessRule,
} from "./forumBoardAccess.js";

const PRO = toBoardAccessRule("36,18", ""); // Underc0de PRO (board 288)
const STAFF = toBoardAccessRule("11,13,30", "");
const member = (groups: number[], over: Partial<ForumMemberAccess> = {}): ForumMemberAccess => ({
  memberId: 7,
  groups,
  isActivated: 1,
  registeredAt: 1_600_000_000,
  ...over,
});

describe("forumBoardAccess: grupos", () => {
  it("parsea listas de SMF ignorando basura y repetidos", () => {
    assert.deepEqual(parseGroupList("36,18, -1,,abc,36,1e3"), [36, 18, -1]);
    assert.deepEqual(parseGroupList(null), []);
    assert.deepEqual(parseGroupList(""), []);
  });

  it("grupos del miembro: id_group + additional_groups (sin negativos)", () => {
    assert.deepEqual(memberGroupsOf(0, "36,4"), [0, 36, 4]);
    assert.deepEqual(memberGroupsOf(36, "36"), [36]);
    assert.deepEqual(memberGroupsOf("x", "-1,18"), [18]);
  });

  it("sección pública: member_groups con 0 y sin 0 en deny", () => {
    assert.equal(isPublicBoard(toBoardAccessRule("-1,0,4", "")), true);
    assert.equal(isPublicBoard(PRO), false);
    assert.equal(isPublicBoard(toBoardAccessRule("0,4", "0")), false);
  });
});

describe("forumBoardAccess: canMemberSeeBoard", () => {
  it("PRO (grupo 36) por grupo principal o adicional ve la 288; miembro común no", () => {
    assert.equal(canMemberSeeBoard(member([36]), PRO), true);
    assert.equal(canMemberSeeBoard(member([0, 36]), PRO), true);
    assert.equal(canMemberSeeBoard(member([0, 18]), PRO), true);
    assert.equal(canMemberSeeBoard(member([0]), PRO), false);
    assert.equal(canMemberSeeBoard(member([0, 4, 5]), PRO), false);
  });

  it("admin (grupo 1) ve todo, incluso si está en deny", () => {
    assert.equal(canMemberSeeBoard(member([1]), PRO), true);
    assert.equal(canMemberSeeBoard(member([0, 1]), STAFF), true);
    assert.equal(canMemberSeeBoard(member([1]), toBoardAccessRule("36", "1")), true);
  });

  it("moderadores y staff: solo por member_groups de la sección", () => {
    assert.equal(canMemberSeeBoard(member([13]), STAFF), true);
    assert.equal(canMemberSeeBoard(member([13]), PRO), false);
    assert.equal(canMemberSeeBoard(member([12]), STAFF), false); // Co Admin no está en la lista
  });

  it("deny_member_groups gana sobre member_groups", () => {
    const rule = toBoardAccessRule("36,18", "18");
    assert.equal(canMemberSeeBoard(member([0, 36, 18]), rule), false);
    assert.equal(canMemberSeeBoard(member([0, 36]), rule), true);
  });

  it("cuenta no activa o baneada (is_activated != 1), sin datos o sin regla: no", () => {
    assert.equal(canMemberSeeBoard(member([36], { isActivated: 0 }), PRO), false);
    assert.equal(canMemberSeeBoard(member([36], { isActivated: 11 }), PRO), false);
    assert.equal(canMemberSeeBoard(undefined, PRO), false);
    assert.equal(canMemberSeeBoard(member([36]), undefined), false);
    assert.equal(canMemberSeeBoard(member([36]), toBoardAccessRule("", "")), false);
  });
});

describe("forumBoardAccess: linkedMembersByUser", () => {
  it("solo vínculos cuyo miembro sigue siendo el mismo (date_registered)", () => {
    const members = new Map([
      [7, member([36], { memberId: 7 })],
      [8, member([36], { memberId: 8, registeredAt: 1_700_000_000 })],
    ]);
    const out = linkedMembersByUser(
      [
        { appUserId: 70, forumMemberId: 7, forumRegisteredAt: 1_600_000_000 },
        { appUserId: 80, forumMemberId: 8, forumRegisteredAt: 1_600_000_000 }, // id reusado
        { appUserId: 90, forumMemberId: 9, forumRegisteredAt: 1_600_000_000 }, // miembro borrado
        { appUserId: 71, forumMemberId: 7, forumRegisteredAt: 0 }, // sin fecha: no
      ],
      members,
    );
    assert.deepEqual([...out.entries()], [[70, 7]]);
  });
});
