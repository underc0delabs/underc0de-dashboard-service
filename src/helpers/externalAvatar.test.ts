import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isLocalUploadPath, normalizeExternalAvatar } from "./externalAvatar.js";

describe("normalizeExternalAvatar", () => {
  it("acepta URLs http(s) absolutas", () => {
    assert.equal(
      normalizeExternalAvatar(" https://underc0de.org/foro/avatar.png "),
      "https://underc0de.org/foro/avatar.png",
    );
    assert.equal(normalizeExternalAvatar("http://i.imgur.com/x.jpg"), "http://i.imgur.com/x.jpg");
  });

  it("rechaza vacío, rutas relativas, otros esquemas y URLs largas", () => {
    assert.equal(normalizeExternalAvatar(""), null);
    assert.equal(normalizeExternalAvatar(null), null);
    assert.equal(normalizeExternalAvatar("Actors/brad.gif"), null);
    assert.equal(normalizeExternalAvatar("../../.env"), null);
    assert.equal(normalizeExternalAvatar("javascript:alert(1)"), null);
    assert.equal(normalizeExternalAvatar("file:///etc/passwd"), null);
    assert.equal(normalizeExternalAvatar(`https://x.com/${"a".repeat(300)}`), null);
  });
});

describe("isLocalUploadPath", () => {
  it("solo los archivos subidos a /uploads se pueden borrar del disco", () => {
    assert.equal(isLocalUploadPath("/uploads/avatars/a.png"), true);
    assert.equal(isLocalUploadPath("uploads/avatars/a.png"), true);
    assert.equal(isLocalUploadPath("https://underc0de.org/a.png"), false);
    assert.equal(isLocalUploadPath("/uploads/../../.env"), false);
    assert.equal(isLocalUploadPath(null), false);
  });
});
