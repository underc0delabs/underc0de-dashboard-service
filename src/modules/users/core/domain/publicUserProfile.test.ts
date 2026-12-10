import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canSeePrivateProfile, toPublicUserProfile } from "./publicUserProfile.js";

const fullUser = {
  id: 7,
  username: "neo",
  name: "Thomas",
  lastname: "Anderson",
  fullName: "Thomas Anderson",
  email: "neo@example.com",
  phone: "+54 11 5555",
  idNumber: "12345678",
  birthday: "1990-01-01",
  fcmToken: "secret-token",
  mercadopago_email: "pay@example.com",
  payments: [{ id: 1 }],
  subscription: { id: 3 },
  vip: true,
  avatar: "/uploads/a.png",
  status: true,
  createdAt: "2024-01-01",
  professionalProfile: {
    headline: "Pentester",
    bio: null,
    skills: ["Python"],
    githubUrl: "https://github.com/neo",
    linkedinUrl: null,
    websiteUrl: null,
    certifications: [],
  },
};

describe("perfil público (get-by-username a terceros)", () => {
  it("no expone datos privados", () => {
    const pub: any = toPublicUserProfile(fullUser);
    for (const key of ["email", "phone", "idNumber", "birthday", "fcmToken", "mercadopago_email", "payments", "subscription"]) {
      assert.equal(key in pub, false, `${key} no debería estar`);
    }
  });

  it("incluye el perfil profesional", () => {
    const pub = toPublicUserProfile(fullUser);
    assert.equal(pub.professionalProfile.headline, "Pentester");
    assert.deepEqual(pub.professionalProfile.skills, ["Python"]);
  });

  it("arma el perfil profesional desde las columnas si no viene armado", () => {
    const pub = toPublicUserProfile({ id: 1, username: "x", headline: "Dev", skills: ["Go"], email: "x@y.z" });
    assert.equal(pub.professionalProfile.headline, "Dev");
    assert.equal((pub as any).email, undefined);
  });

  it("solo el dueño o el panel ven el perfil completo", () => {
    assert.equal(canSeePrivateProfile(undefined, fullUser), false);
    assert.equal(canSeePrivateProfile({ id: "8" }, fullUser), false);
    assert.equal(canSeePrivateProfile({ id: "7" }, fullUser), true);
    assert.equal(canSeePrivateProfile({ isDashboardUser: true }, fullUser), true);
    // Nombre o email del foro ya no alcanzan (cualquiera registra un nombre libre).
    assert.equal(canSeePrivateProfile({ forumMemberName: "NEO", isNewUser: true }, fullUser), false);
    assert.equal(canSeePrivateProfile({ forumEmail: fullUser.email }, fullUser), false);
    assert.equal(canSeePrivateProfile({ forumEmail: " " }, { ...fullUser, email: " " }), false);
  });
});
