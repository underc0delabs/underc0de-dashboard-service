import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  createConcurrencyGate,
  DEFAULT_FORUM_SEARCH_LIMITS,
  forumSearchLimitsFromEnv,
} from "./searchLimits.js";

describe("forumSearchLimitsFromEnv", () => {
  it("sin env usa los valores por defecto (más bajos que los anteriores 10/40)", () => {
    assert.deepEqual(forumSearchLimitsFromEnv({}), DEFAULT_FORUM_SEARCH_LIMITS);
    assert.ok(DEFAULT_FORUM_SEARCH_LIMITS.perUser < 10);
    assert.ok(DEFAULT_FORUM_SEARCH_LIMITS.perIp < 40);
  });

  it("toma enteros válidos del env", () => {
    assert.deepEqual(
      forumSearchLimitsFromEnv({
        FORUM_SEARCH_PER_USER_PER_MIN: "4",
        FORUM_SEARCH_PER_IP_PER_MIN: " 12 ",
        FORUM_SEARCH_MAX_CONCURRENT: "2",
      }),
      { perUser: 4, perIp: 12, maxConcurrent: 2 },
    );
  });

  it("valores inválidos o fuera de rango vuelven al defecto", () => {
    const limits = forumSearchLimitsFromEnv({
      FORUM_SEARCH_PER_USER_PER_MIN: "0",
      FORUM_SEARCH_PER_IP_PER_MIN: "-5",
      FORUM_SEARCH_MAX_CONCURRENT: "abc",
    });
    assert.deepEqual(limits, DEFAULT_FORUM_SEARCH_LIMITS);
    assert.equal(forumSearchLimitsFromEnv({ FORUM_SEARCH_MAX_CONCURRENT: "1e3" }).maxConcurrent, 3);
    assert.equal(forumSearchLimitsFromEnv({ FORUM_SEARCH_PER_USER_PER_MIN: "99999" }).perUser, 6);
  });

  it("el techo por IP nunca queda debajo del de un usuario", () => {
    const limits = forumSearchLimitsFromEnv({
      FORUM_SEARCH_PER_USER_PER_MIN: "30",
      FORUM_SEARCH_PER_IP_PER_MIN: "10",
    });
    assert.equal(limits.perIp, 30);
  });
});

const fakeRes = () => {
  const res: any = new EventEmitter();
  res.statusCode = 200;
  res.body = null;
  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body: unknown) => {
    res.body = body;
    return res;
  };
  return res;
};

describe("createConcurrencyGate", () => {
  it("deja pasar hasta el máximo y rechaza con 429 el resto", () => {
    const gate = createConcurrencyGate(2);
    let passed = 0;
    const r1 = fakeRes();
    const r2 = fakeRes();
    const r3 = fakeRes();
    gate({} as any, r1, () => passed++);
    gate({} as any, r2, () => passed++);
    gate({} as any, r3, () => passed++);
    assert.equal(passed, 2);
    assert.equal(r3.statusCode, 429);
    assert.equal(gate.active(), 2);
  });

  it("libera el lugar al terminar o al cortarse la conexión (una sola vez)", () => {
    const gate = createConcurrencyGate(1);
    const r1 = fakeRes();
    gate({} as any, r1, () => {});
    assert.equal(gate.active(), 1);
    r1.emit("finish");
    r1.emit("close");
    assert.equal(gate.active(), 0);
    const r2 = fakeRes();
    let passed = false;
    gate({} as any, r2, () => (passed = true));
    assert.equal(passed, true);
    r2.emit("close");
    assert.equal(gate.active(), 0);
  });
});
