import IMerchant from "./entities/IMerchant.js";

export const normalizeMerchantPayload = (
  body: IMerchant | Record<string, unknown>,
): Record<string, unknown> => {
  const payload = { ...(body as Record<string, unknown>) };
  const category = payload.category;
  if (
    category === "" ||
    category === "null" ||
    category === "undefined" ||
    category === null ||
    category === undefined
  ) {
    payload.category = null;
  }
  // El panel manda "" cuando el email queda vacío; el validador isEmail de Sequelize
  // rechaza "" (daba 500 al crear comercios sin email). Vacío => null.
  if (typeof payload.email === "string") {
    const email = payload.email.trim();
    payload.email = email === "" || email === "null" || email === "undefined" ? null : email;
  }
  return payload;
};
