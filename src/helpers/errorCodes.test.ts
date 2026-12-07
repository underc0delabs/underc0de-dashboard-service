import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { areaFromPath, CodedError, defaultErrorCode, ERROR_CODES, resolveErrorCode } from "./errorCodes.js";
import { ErrorResponse } from "./api.js";
import { errorCodesMiddleware } from "../middlewares/ErrorCodes.js";

const fakeRes = () => {
  const out: any = { statusCode: 200, body: undefined };
  out.status = (s: number) => {
    out.statusCode = s;
    return out;
  };
  out.json = (b: any) => {
    out.body = b;
    return out;
  };
  return out;
};

describe("códigos de error", () => {
  it("arma el área a partir de la ruta", () => {
    assert.equal(areaFromPath("/api/v1/raffles/3?x=1"), "RAF");
    assert.equal(areaFromPath("/api/v1/users/get-by-username/x"), "USE");
    assert.equal(defaultErrorCode("/api/v1/connections/resolve", 404), "UC-CON-404");
  });

  it("usa el código propio del error o el de su nombre", () => {
    assert.equal(resolveErrorCode(new CodedError(ERROR_CODES.MP_EMAIL_INVALID, "x")), "UC-MP-001");
    const e = new Error("no");
    e.name = "UserNotExistException";
    assert.equal(resolveErrorCode(e), "UC-USR-001");
    assert.equal(resolveErrorCode(new Error("x")), undefined);
  });

  it("ErrorResponse toma status y código del CodedError y agrega una ref", () => {
    const res = fakeRes();
    ErrorResponse(res, new CodedError(ERROR_CODES.MP_EMAIL_IS_COLLECTOR, "Ese email no", 400));
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "UC-MP-002");
    assert.equal(res.body.msg, "Ese email no");
    assert.match(res.body.ref, /^[0-9a-f]{6}$/);
  });

  it("un error interno no muestra su mensaje técnico, pero sí código y ref", () => {
    const res = fakeRes();
    const e = new Error('relation "Users" does not exist');
    e.name = "SequelizeDatabaseError";
    const prev = console.error;
    console.error = () => undefined;
    try {
      ErrorResponse(res, e);
    } finally {
      console.error = prev;
    }
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.msg, "Error interno del servidor.");
    assert.equal(res.body.code, "UC-SRV-500");
  });

  it("el middleware completa code y ref en respuestas de error que no los traen", () => {
    const res = fakeRes();
    const req: any = { method: "GET", originalUrl: "/api/v1/raffles/9" };
    const prev = console.warn;
    console.warn = () => undefined;
    try {
      errorCodesMiddleware(req, res, () => undefined);
      res.status(404).json({ success: false, msg: "No existe" });
    } finally {
      console.warn = prev;
    }
    assert.equal(res.body.code, "UC-RAF-404");
    assert.match(res.body.ref, /^[0-9a-f]{6}$/);
    assert.equal(res.body.msg, "No existe");
  });

  it("el middleware no toca respuestas exitosas", () => {
    const res = fakeRes();
    errorCodesMiddleware({ method: "GET", originalUrl: "/api/v1/x" } as any, res, () => undefined);
    res.status(200).json({ success: true });
    assert.deepEqual(res.body, { success: true });
  });
});
