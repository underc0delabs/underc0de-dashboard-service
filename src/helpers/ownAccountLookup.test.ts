import { test } from "node:test";
import assert from "node:assert/strict";
import { ownAccountIdForForumLookup } from "./ownAccountLookup.js";

test("devuelve la cuenta propia cuando buscan por su nombre del foro", () => {
  assert.equal(ownAccountIdForForumLookup({ id: "212", forumMemberName: "richard" }, "richard"), "212");
  assert.equal(ownAccountIdForForumLookup({ id: 212, forumMemberName: " Richard " }, "RICHARD"), "212");
});

test("no devuelve nada si buscan a otra persona", () => {
  assert.equal(ownAccountIdForForumLookup({ id: "212", forumMemberName: "richard" }, "otro"), null);
});

test("no aplica sin identidad del foro, sin id, a usuarios nuevos ni al panel", () => {
  assert.equal(ownAccountIdForForumLookup(undefined, "richard"), null);
  assert.equal(ownAccountIdForForumLookup({ id: "212" }, "richard"), null);
  assert.equal(ownAccountIdForForumLookup({ forumMemberName: "richard" }, "richard"), null);
  assert.equal(ownAccountIdForForumLookup({ isNewUser: true, forumMemberName: "richard" }, "richard"), null);
  assert.equal(ownAccountIdForForumLookup({ id: "1", isDashboardUser: true, forumMemberName: "richard" }, "richard"), null);
  assert.equal(ownAccountIdForForumLookup({ id: "212", forumMemberName: "richard" }, ""), null);
});
