import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isProfileComplete,
  missingProfileFields,
  missingSignupFields,
  profileCompletenessSummary,
} from "./profileCompleteness.js";

const complete = {
  name: "Ana",
  lastname: "Pérez",
  phone: "1122334455",
  birthday: "1990-05-10T03:00:00.000Z",
  country: "Argentina",
  province: "Córdoba",
};

describe("isProfileComplete", () => {
  it("true con los seis campos", () => {
    assert.equal(isProfileComplete(complete), true);
    assert.deepEqual(missingProfileFields(complete), []);
  });

  it("false si falta alguno, con espacios o con fecha inválida", () => {
    assert.equal(isProfileComplete({ ...complete, phone: "  " }), false);
    assert.equal(isProfileComplete({ ...complete, birthday: null }), false);
    assert.equal(isProfileComplete({ ...complete, birthday: "no-es-fecha" }), false);
    assert.deepEqual(missingProfileFields({ name: "Ana", lastname: "Pérez" }), [
      "phone",
      "birthday",
      "country",
      "province",
    ]);
  });

  it("false para null/undefined y acepta instancias tipo Sequelize", () => {
    assert.equal(isProfileComplete(null), false);
    assert.equal(isProfileComplete(undefined), false);
    const row = { get: (key: string) => (complete as any)[key] };
    assert.equal(isProfileComplete(row), true);
  });

  it("acepta Date en birthday", () => {
    assert.equal(isProfileComplete({ ...complete, birthday: new Date(1990, 4, 10) }), true);
  });

  it("resume para las respuestas del propio usuario", () => {
    assert.deepEqual(profileCompletenessSummary({ ...complete, country: "" }), {
      profileComplete: false,
      missingProfileFields: ["country"],
    });
  });
});

describe("missingSignupFields (alta mínima)", () => {
  it("solo exige nombre y apellido", () => {
    assert.deepEqual(missingSignupFields({ name: "Ana", lastname: "Pérez" }), []);
    assert.deepEqual(missingSignupFields({ name: "Ana" }), ["lastname"]);
    assert.deepEqual(missingSignupFields({ name: " ", lastname: "" }), ["name", "lastname"]);
  });
});
