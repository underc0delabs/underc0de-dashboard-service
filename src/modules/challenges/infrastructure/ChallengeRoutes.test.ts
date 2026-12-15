import assert from "node:assert/strict";
import test from "node:test";
import type { NextFunction, Request, Response } from "express";
import { DEFAULT_PUBLIC_ORIGINS, publicOriginGuard, publicOrigins } from "./ChallengeRoutes.js";

const fakeRes = () => {
  const headers = new Map<string, string>([["access-control-allow-origin", "*"]]);
  const res = {
    statusCode: 200,
    body: null as unknown,
    headers,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    removeHeader(name: string) {
      headers.delete(name.toLowerCase());
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  return res;
};

const run = (origin: string | undefined) => {
  const req = { headers: origin === undefined ? {} : { origin } } as unknown as Request;
  const res = fakeRes();
  let nextCalled = false;
  publicOriginGuard(["https://underc0de.org"])(req, res as unknown as Response, (() => {
    nextCalled = true;
  }) as NextFunction);
  return { res, nextCalled };
};

test("origen permitido: pasa y devuelve ACAO con el origen exacto (no *)", () => {
  const { res, nextCalled } = run("https://underc0de.org");
  assert.equal(nextCalled, true);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://underc0de.org");
  assert.equal(res.headers.get("vary"), "Origin");
});

test("otro origen: 403 UC-CHL-008 y sin ACAO", () => {
  for (const origin of ["https://evil.example", "https://underc0de.org.evil.example", "null", "http://underc0de.org"]) {
    const { res, nextCalled } = run(origin);
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
    assert.equal((res.body as { code?: string }).code, "UC-CHL-008");
    assert.equal(res.headers.has("access-control-allow-origin"), false);
  }
});

test("sin Origin (curl/app): pasa sin ACAO (el freno es el límite por IP)", () => {
  const { res, nextCalled } = run(undefined);
  assert.equal(nextCalled, true);
  assert.equal(res.headers.has("access-control-allow-origin"), false);
});

test("publicOrigins: default underc0de.org; del env solo https válidos", () => {
  assert.deepEqual(publicOrigins({}), DEFAULT_PUBLIC_ORIGINS);
  assert.deepEqual(
    publicOrigins({ CHALLENGE_PUBLIC_ORIGINS: "https://underc0de.org/, *, javascript:x, http://localhost:8000" }),
    ["https://underc0de.org", "http://localhost:8000"],
  );
});
