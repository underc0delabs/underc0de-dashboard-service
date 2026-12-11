/** Resumen sin datos personales de un error de creación de suscripción (para logs). */
export const describeCreateFailure = (error: any, userId: unknown) => {
  const mpData = error?.response?.data
  // Solo valores con forma de código (sin @ ni espacios): un texto libre podría traer un email.
  const pick = (v: unknown) =>
    typeof v === "number"
      ? v
      : typeof v === "string" && /^[A-Za-z0-9_.:-]{1,60}$/.test(v)
        ? v
        : undefined
  return {
    userId: /^\d+$/.test(String(userId ?? "")) ? Number(userId) : undefined,
    errorName: pick(error?.name),
    errorCode: pick(error?.code),
    httpStatus: typeof error?.status === "number" ? error.status : undefined,
    mpHttpStatus: error?.response?.status,
    mpError: pick(mpData?.error),
    mpCauseCode: pick(Array.isArray(mpData?.cause) ? mpData.cause[0]?.code : mpData?.cause?.code),
    sqlState: pick(error?.parent?.code ?? error?.original?.code),
  }
}
