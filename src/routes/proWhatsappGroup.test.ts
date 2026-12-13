import test from "node:test";
import assert from "node:assert/strict";
import { isWhatsappInviteUrl } from "./ProWhatsappGroupRoute.js";

test("isWhatsappInviteUrl acepta solo invitaciones https de chat.whatsapp.com", () => {
  assert.equal(isWhatsappInviteUrl("https://chat.whatsapp.com/AbCdEfGh1234567890Xyz?s=cl&p=a&iam=2"), true);
  assert.equal(isWhatsappInviteUrl("https://chat.whatsapp.com/AbCdEfGh1234567890Xyz"), true);
  assert.equal(isWhatsappInviteUrl("http://chat.whatsapp.com/AbCdEfGh1234567890Xyz"), false);
  assert.equal(isWhatsappInviteUrl("https://evil.com/chat.whatsapp.com/x"), false);
  assert.equal(isWhatsappInviteUrl("javascript:alert(1)"), false);
  assert.equal(isWhatsappInviteUrl(undefined), false);
  assert.equal(isWhatsappInviteUrl(""), false);
});
