import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildExternalReference,
  isValidMpPreapprovalId,
  parseExternalReferenceUserId,
  proveMpOwnership,
} from "./mercadoPagoOwnership.js";
import { resolveIsProAfterMpSync, userHasActiveEntitlement } from "../../../users/core/domain/userVipPolicy.js";

describe("isValidMpPreapprovalId", () => {
  it("acepta ids de MP (hex de 32) y alfanuméricos con - y _", () => {
    assert.equal(isValidMpPreapprovalId("2c938084726fca480172750000000000"), true);
    assert.equal(isValidMpPreapprovalId("mp-1"), true);
  });

  it("ATAQUE: rechaza path traversal, query, espacios y largos excesivos", () => {
    for (const bad of [
      "../v1/payments/search",
      "abc/def",
      "abc?x=1",
      "abc#x",
      "a b",
      "abc%2F..",
      "",
      "a".repeat(65),
      undefined,
      123,
    ]) {
      assert.equal(isValidMpPreapprovalId(bad as any), false, String(bad));
    }
  });
});

describe("external_reference", () => {
  it("ida y vuelta con el id del usuario", () => {
    assert.equal(buildExternalReference(42), "uc-user:42");
    assert.equal(parseExternalReferenceUserId("uc-user:42"), "42");
  });

  it("ignora referencias ajenas o mal formadas", () => {
    for (const bad of ["42", "uc-user:", "uc-user:0", "uc-user:4x", "uc-user:-1", "otra:42", null, 42]) {
      assert.equal(parseExternalReferenceUserId(bad as any), null, String(bad));
    }
  });

  it("no arma referencias con ids inválidos", () => {
    assert.throws(() => buildExternalReference("1;DROP"));
    assert.throws(() => buildExternalReference(""));
  });
});

describe("proveMpOwnership", () => {
  const base = { userId: "5", appEmail: "yo@app.com" };

  it("fila propia, external_reference propio o email de la cuenta son prueba", () => {
    assert.equal(proveMpOwnership({ ...base, detail: {}, linkedUserId: 5 }), "owner_row");
    assert.equal(
      proveMpOwnership({ ...base, detail: { external_reference: "uc-user:5" }, linkedUserId: null }),
      "external_reference"
    );
    assert.equal(
      proveMpOwnership({ ...base, detail: { payer_email: " YO@app.com " }, linkedUserId: null }),
      "payer_email"
    );
  });

  it("ATAQUE: email de otro, fila de otro o external_reference de otro no son prueba", () => {
    assert.equal(
      proveMpOwnership({ ...base, detail: { payer_email: "victima@mp.com" }, linkedUserId: null }),
      null
    );
    assert.equal(
      proveMpOwnership({ ...base, detail: { payer_email: "yo@app.com" }, linkedUserId: 9 }),
      null
    );
    assert.equal(
      proveMpOwnership({
        ...base,
        detail: { payer_email: "yo@app.com", external_reference: "uc-user:9" },
        linkedUserId: null,
      }),
      null
    );
  });

  it("una cuenta sin email no prueba nada con un pagador sin email", () => {
    assert.equal(
      proveMpOwnership({ userId: "5", appEmail: "", detail: { payer_email: "" }, linkedUserId: null }),
      null
    );
  });
});

describe("is_pro sobre todas las suscripciones", () => {
  const authorized = { status: "ACTIVE", provider: "mercadopago", mpPreapprovalId: "auth1" };

  it("un PENDING nuevo no baja el PRO de una MP autorizada", () => {
    assert.equal(
      resolveIsProAfterMpSync(false, [authorized, { status: "PENDING", mpPreapprovalId: "new1" }], "new1"),
      true
    );
  });

  it("Apple activa o grant interno alcanzan", () => {
    assert.equal(userHasActiveEntitlement([{ status: "ACTIVE", provider: "apple", mpPreapprovalId: "apple-1" }]), true);
    assert.equal(userHasActiveEntitlement([{ status: "ACTIVE", mpPreapprovalId: "admin-3" }]), true);
    assert.equal(userHasActiveEntitlement([{ status: "ACTIVE", mpPreapprovalId: "owner-3" }]), true);
  });

  it("la fila del preapproval sincronizado se ignora (puede estar desactualizada)", () => {
    // La base todavía dice ACTIVE pero MP acaba de decir cancelled.
    assert.equal(resolveIsProAfterMpSync(false, [authorized], "auth1"), false);
  });

  it("sin nada activo no es PRO", () => {
    assert.equal(
      resolveIsProAfterMpSync(false, [{ status: "CANCELLED", mpPreapprovalId: "x" }, { status: "PENDING", mpPreapprovalId: "y" }]),
      false
    );
  });
});
