import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildProfessionalUpdate,
  parseProfessionalProfileInput,
  PROFESSIONAL_LIMITS,
  ProfessionalProfileValidationError,
  toPublicProfessionalProfile,
  validatePublicUrl,
} from "./professionalProfile.js";

describe("perfil profesional - validación", () => {
  it("acepta un perfil completo y normaliza textos", () => {
    const values = buildProfessionalUpdate({
      headline: "  Pentester   & dev  ",
      bio: "Hola\nsoy dev",
      skills: ["Python", " Docker ", "python", ""],
      githubUrl: "https://github.com/underc0de",
      linkedinUrl: "https://www.linkedin.com/in/alguien",
      websiteUrl: "http://example.com/portfolio",
      certifications: [
        { name: "OSCP", issuer: "OffSec", year: 2023, url: "https://example.com/oscp" },
        { name: "", issuer: "", year: "", url: "" },
      ],
    });
    assert.equal(values.headline, "Pentester & dev");
    assert.equal(values.bio, "Hola\nsoy dev");
    assert.deepEqual(values.skills, ["Python", "Docker"]);
    assert.equal(values.githubUrl, "https://github.com/underc0de");
    assert.deepEqual(values.certifications, [
      { name: "OSCP", issuer: "OffSec", year: 2023, url: "https://example.com/oscp" },
    ]);
  });

  it("solo toma las claves presentes (no pisa lo que no vino)", () => {
    const { values } = parseProfessionalProfileInput({ name: "x", headline: "Dev" });
    assert.deepEqual(values, { headline: "Dev" });
  });

  it("acepta el objeto anidado professionalProfile", () => {
    const { values } = parseProfessionalProfileInput({ professionalProfile: { bio: "Bio" } });
    assert.deepEqual(values, { bio: "Bio" });
  });

  it("vaciar un campo guarda '' o [] (el repositorio descarta null)", () => {
    const { values, errors } = parseProfessionalProfileInput({
      headline: null,
      githubUrl: "",
      skills: null,
      certifications: null,
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(values, { headline: "", githubUrl: "", skills: [], certifications: [] });
  });

  it("acepta skills como texto separado por comas", () => {
    const { values } = parseProfessionalProfileInput({ skills: "react, node.js ,  " });
    assert.deepEqual(values.skills, ["react", "node.js"]);
  });

  it("rechaza largos máximos", () => {
    const { errors } = parseProfessionalProfileInput({
      headline: "a".repeat(PROFESSIONAL_LIMITS.headline + 1),
      bio: "b".repeat(PROFESSIONAL_LIMITS.bio + 1),
    });
    assert.deepEqual(errors.map((e) => e.field), ["headline", "bio"]);
  });

  it("rechaza demasiadas skills o skills muy largas", () => {
    const many = Array.from({ length: PROFESSIONAL_LIMITS.skills + 1 }, (_, i) => `skill${i}`);
    assert.equal(parseProfessionalProfileInput({ skills: many }).errors[0].field, "skills");
    assert.equal(
      parseProfessionalProfileInput({ skills: ["x".repeat(PROFESSIONAL_LIMITS.skillLength + 1)] })
        .errors[0].field,
      "skills",
    );
    assert.equal(parseProfessionalProfileInput({ skills: [1, 2] }).errors[0].field, "skills");
  });

  it("rechaza demasiadas certificaciones y datos inválidos", () => {
    const many = Array.from({ length: PROFESSIONAL_LIMITS.certifications + 1 }, (_, i) => ({ name: `c${i}` }));
    assert.equal(parseProfessionalProfileInput({ certifications: many }).errors[0].field, "certifications");
    assert.equal(
      parseProfessionalProfileInput({ certifications: [{ issuer: "X" }] }).errors[0].field,
      "certifications[0].name",
    );
    assert.equal(
      parseProfessionalProfileInput({ certifications: [{ name: "X", year: 1800 }] }).errors[0].field,
      "certifications[0].year",
    );
    assert.equal(
      parseProfessionalProfileInput({ certifications: [{ name: "X", url: "javascript:alert(1)" }] }).errors[0].field,
      "certifications[0].url",
    );
    assert.equal(parseProfessionalProfileInput({ certifications: "OSCP" }).errors[0].field, "certifications");
  });

  it("las URLs tienen que ser http/https y del sitio correcto", () => {
    for (const bad of ["javascript:alert(1)", "ftp://example.com", "example.com", "https://user:pw@example.com", "http://localhost"]) {
      assert.ok("error" in validatePublicUrl(bad), bad);
    }
    assert.ok("error" in validatePublicUrl("https://evil.com/github.com", "github.com"));
    assert.ok("error" in validatePublicUrl("https://notgithub.com/x", "github.com"));
    assert.deepEqual(validatePublicUrl("https://gist.github.com/x", "github.com"), {
      value: "https://gist.github.com/x",
    });
    const { errors } = parseProfessionalProfileInput({ linkedinUrl: "https://github.com/x" });
    assert.equal(errors[0].field, "linkedinUrl");
  });

  it("buildProfessionalUpdate tira UC-PRO-001 con status 400", () => {
    assert.throws(
      () => buildProfessionalUpdate({ websiteUrl: "nope" }),
      (e: any) =>
        e instanceof ProfessionalProfileValidationError &&
        e.code === "UC-PRO-001" &&
        e.status === 400 &&
        e.message.includes("websiteUrl"),
    );
  });
});

describe("perfil profesional - vista pública", () => {
  it("tolera filas viejas sin datos", () => {
    assert.deepEqual(toPublicProfessionalProfile({}), {
      headline: null,
      bio: null,
      skills: [],
      githubUrl: null,
      linkedinUrl: null,
      websiteUrl: null,
      certifications: [],
    });
  });

  it("convierte '' en null y parsea JSON guardado como texto", () => {
    const p = toPublicProfessionalProfile({
      headline: "",
      skills: '["Go"]',
      certifications: [{ name: "CEH", year: 2020 }, { name: "" }],
    });
    assert.equal(p.headline, null);
    assert.deepEqual(p.skills, ["Go"]);
    assert.deepEqual(p.certifications, [{ name: "CEH", issuer: null, year: 2020, url: null }]);
  });
});
