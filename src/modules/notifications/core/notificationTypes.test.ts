import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PREFERENCES,
  isAllowedByPreferences,
  parsePreferencesInput,
  preferenceKeyForType,
  resolvePreferences,
} from "./notificationTypes.js";

test("preferencias por defecto: todo activado", () => {
  assert.deepEqual(resolvePreferences(null), { raffles: true, benefits: true, events: true, forum: true });
  assert.deepEqual(resolvePreferences({ events: false }), { ...DEFAULT_PREFERENCES, events: false });
});

test("cada tipo cae en su categoría; generic no tiene categoría", () => {
  assert.equal(preferenceKeyForType("raffle_new"), "raffles");
  assert.equal(preferenceKeyForType("raffle_closing"), "raffles");
  assert.equal(preferenceKeyForType("raffle_result"), "raffles");
  assert.equal(preferenceKeyForType("benefit_new"), "benefits");
  assert.equal(preferenceKeyForType("event_reminder"), "events");
  assert.equal(preferenceKeyForType("forum_reply"), "forum");
  assert.equal(preferenceKeyForType("private_message"), "forum");
  assert.equal(preferenceKeyForType("friend_birthday"), "events");
  assert.equal(preferenceKeyForType("generic"), null);
});

test("isAllowedByPreferences respeta la categoría apagada; generic siempre pasa", () => {
  const prefs = { raffles: false, benefits: true, events: true, forum: false };
  assert.equal(isAllowedByPreferences("raffle_new", prefs), false);
  assert.equal(isAllowedByPreferences("forum_reply", prefs), false);
  assert.equal(isAllowedByPreferences("benefit_new", prefs), true);
  assert.equal(isAllowedByPreferences("generic", { raffles: false, benefits: false, events: false, forum: false }), true);
  assert.equal(isAllowedByPreferences("event_reminder", null), true);
});

test("parsePreferencesInput: acepta parciales y rechaza claves o valores inválidos", () => {
  assert.deepEqual(parsePreferencesInput({ raffles: false }), { raffles: false });
  assert.deepEqual(parsePreferencesInput({}), {});
  for (const bad of [null, [], "x", { raffles: "false" }, { news: true }]) {
    assert.throws(() => parsePreferencesInput(bad), (e: any) => e.code === "UC-NTF-004");
  }
});
