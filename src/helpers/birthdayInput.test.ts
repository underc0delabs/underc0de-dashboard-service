import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_BIRTHDAY_RANGE,
  ageOn,
  checkBirthday,
  isBlankBirthday,
  parseBirthdayStrict,
  requireValidBirthday,
} from "./birthdayInput.js";

const NOW = new Date(2026, 11, 26, 12, 0, 0);

describe("parseBirthdayStrict", () => {
  it("acepta dd/MM/yyyy (app), YYYY-MM-DD e ISO (panel)", () => {
    const d = parseBirthdayStrict("10/05/1990")!;
    assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate()], [1990, 4, 10]);
    const y = parseBirthdayStrict("1990-05-10")!;
    assert.deepEqual([y.getFullYear(), y.getMonth(), y.getDate()], [1990, 4, 10]);
    assert.equal(parseBirthdayStrict("1990-05-10T03:00:00.000Z")!.toISOString(), "1990-05-10T03:00:00.000Z");
  });

  it("no inventa fechas: basura, 31/02 o vacío dan null (antes daba 'hoy')", () => {
    for (const bad of ["", "   ", "hola", "31/02/1990", "00/01/1990", "1990-13-01", "10/05/90", 12345, {}, null, undefined]) {
      assert.equal(parseBirthdayStrict(bad as any), null, String(bad));
    }
  });
});

describe("checkBirthday (app: 10 a 100 años)", () => {
  it("edad calendario", () => {
    assert.equal(ageOn(new Date(2016, 11, 26), NOW), 10);
    assert.equal(ageOn(new Date(2016, 11, 27), NOW), 9);
  });

  it("acepta el rango y rechaza menores de 10, mayores de 100 y futuras", () => {
    assert.equal(checkBirthday("26/12/2016", undefined, NOW).ok, true);
    assert.equal(checkBirthday("27/12/2016", undefined, NOW).ok, false);
    assert.equal(checkBirthday("27/12/1925", undefined, NOW).ok, true);
    assert.equal(checkBirthday("01/01/1900", undefined, NOW).ok, false);
    assert.equal(checkBirthday("01/01/2030", undefined, NOW).ok, false);
    assert.deepEqual(checkBirthday("xx", undefined, NOW), { ok: false, reason: "invalid" });
  });

  it("el panel puede corregir fechas viejas, pero no futuras ni antes de 1900", () => {
    assert.equal(checkBirthday("01/01/2022", ADMIN_BIRTHDAY_RANGE, NOW).ok, true);
    assert.equal(checkBirthday("01/01/2030", ADMIN_BIRTHDAY_RANGE, NOW).ok, false);
    assert.equal(checkBirthday("01/01/1850", ADMIN_BIRTHDAY_RANGE, NOW).ok, false);
  });

  it("requireValidBirthday tira 400 con UC-USR-005", () => {
    assert.throws(() => requireValidBirthday("31/02/1990", undefined, NOW), (e: any) => {
      assert.equal(e.status, 400);
      assert.equal(e.code, "UC-USR-005");
      return true;
    });
    assert.equal(requireValidBirthday("10/05/1990", undefined, NOW).getFullYear(), 1990);
  });

  it("isBlankBirthday", () => {
    assert.equal(isBlankBirthday(""), true);
    assert.equal(isBlankBirthday(null), true);
    assert.equal(isBlankBirthday(" 10/05/1990 "), false);
  });
});
