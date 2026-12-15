import test from "node:test";
import assert from "node:assert/strict";
import { isValidPushToken, type PushTokenStore } from "./pushTokens.js";
import { SaveFcmTokenAction } from "../../users/core/actions/SaveFcmTokenAction.js";

const FCM = "dXb3k9QwR0eYp:APA91bH_" + "x".repeat(130);

test("isValidPushToken: acepta tokens FCM y rechaza JWT y basura", () => {
  assert.equal(isValidPushToken(FCM), true);
  assert.equal(isValidPushToken("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln"), false);
  assert.equal(isValidPushToken(""), false);
  assert.equal(isValidPushToken("tok en"), false);
  assert.equal(isValidPushToken("<script>"), false);
  assert.equal(isValidPushToken("a".repeat(4097)), false);
  assert.equal(isValidPushToken(123), false);
});

const fakeStore = () => {
  const calls: string[] = [];
  const store: PushTokenStore = {
    async register(userId, token) { calls.push(`register:${userId}:${token.slice(0, 5)}`); },
    async unregister(userId) { calls.push(`unregister:${userId}`); return true; },
    async tokensByUser() { return new Map(); },
    async removeInvalid() { return 0; },
  };
  return { store, calls };
};

test("SaveFcmTokenAction: registra el dispositivo de la cuenta y rechaza un JWT", async () => {
  const { store, calls } = fakeStore();
  const repo: any = { getById: async (id: string) => (id === "7" ? { id: 7 } : null) };
  const action = SaveFcmTokenAction(repo, store);
  const saved = await action.execute({ token: ` ${FCM} `, userId: "7" });
  assert.equal(saved.fcmToken, FCM);
  assert.deepEqual(calls, ["register:7:dXb3k"]);
  await assert.rejects(action.execute({ token: "eyJa.eyJb.c2ln", userId: "7" }), /no es válido/);
  await assert.rejects(action.execute({ token: FCM, userId: "8" }), /Todavía no hay un usuario/);
  assert.deepEqual(await action.remove({ token: FCM, userId: "7" }), { removed: true });
  assert.deepEqual(await action.remove({ token: FCM, userId: "abc" }), { removed: false });
});
