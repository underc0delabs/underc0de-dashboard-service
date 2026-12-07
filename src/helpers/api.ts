import { Response } from "express";
import {
  ERROR_CODES,
  isInternalError,
  newErrorRef,
  resolveErrorCode,
} from "./errorCodes.js";

export const SuccessResponse = (res:Response,status:number,msg:string,result:any, pagination?:any) => {
    return res.status(status).json({
      status,
      success: true,
      msg,
      result,
      pagination
    })
  }

/**
 * Respuesta de error con código propio (`code`) y referencia (`ref`).
 * Sin status explícito usa el del error (CodedError) o 500. Los 500 dejan el stack
 * en el log con la ref; si el error es interno (SQL, TypeError…) el usuario ve un
 * mensaje genérico, pero con la ref se encuentra el detalle.
 */
export const ErrorResponse = (res:Response, error:Error, status?:number) => {
    const httpStatus = status ?? (error as any)?.status ?? 500
    const ref = newErrorRef()
    const code =
      resolveErrorCode(error) ??
      (httpStatus >= 500 ? ERROR_CODES.SRV_INTERNAL : undefined)
    const hideMessage = httpStatus >= 500 && isInternalError(error)
    if (httpStatus >= 500) {
      console.error(`[ERR ${ref}] ${code ?? ""} stack:`, error?.stack ?? error)
    }
    res.status(httpStatus).json({
      status: httpStatus,
      success: false,
      msg: hideMessage
        ? "Error interno del servidor."
        : error?.message || "Error inesperado.",
      ...(code ? { code } : {}),
      ref,
      result: null,
      pagination: null
    })
  }
