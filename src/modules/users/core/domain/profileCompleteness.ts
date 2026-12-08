/**
 * Completitud del perfil de un usuario de la app.
 *
 * El alta pide solo lo mínimo (nombre y apellido); el resto se completa después
 * desde Perfil. `isProfileComplete` es el helper reutilizable para cualquier
 * módulo que dé algo a cambio de tener el perfil completo (por ejemplo, la
 * chance extra en sorteos): no dupliquen la regla, importen este.
 */

/** Lo que el alta exige para crear la cuenta de la app. */
export const MINIMAL_SIGNUP_FIELDS = ["name", "lastname"] as const;

/** Lo que tiene que tener un perfil para considerarse completo. */
export const PROFILE_COMPLETE_FIELDS = [
  "name",
  "lastname",
  "phone",
  "birthday",
  "country",
  "province",
] as const;

export type ProfileField = (typeof PROFILE_COMPLETE_FIELDS)[number];

const readField = (user: unknown, key: string): unknown => {
  if (!user || typeof user !== "object") return undefined;
  const record = user as {
    get?: (key: string) => unknown;
    [key: string]: unknown;
  };
  // Instancias de Sequelize sin toJSON() previo.
  if (typeof record.get === "function") {
    const value = record.get(key);
    if (value !== undefined) return value;
  }
  return record[key];
};

const hasText = (value: unknown): boolean =>
  typeof value === "string" && value.trim().length > 0;

const isValidDate = (value: unknown): boolean => {
  if (value == null || value === "") return false;
  const date = value instanceof Date ? value : new Date(String(value));
  return !Number.isNaN(date.getTime());
};

const isFieldFilled = (user: unknown, field: ProfileField): boolean => {
  const value = readField(user, field);
  return field === "birthday" ? isValidDate(value) : hasText(value);
};

/** Campos del perfil que faltan, en el orden de PROFILE_COMPLETE_FIELDS. */
export const missingProfileFields = (user: unknown): ProfileField[] =>
  PROFILE_COMPLETE_FIELDS.filter((field) => !isFieldFilled(user, field));

/** true si el usuario tiene nombre, apellido, teléfono, nacimiento, país y provincia. */
export const isProfileComplete = (user: unknown): boolean =>
  Boolean(user) && missingProfileFields(user).length === 0;

/** Campos del alta mínima que faltan (vacío = se puede crear la cuenta). */
export const missingSignupFields = (body: unknown): string[] =>
  MINIMAL_SIGNUP_FIELDS.filter((field) => !hasText(readField(body, field)));

/** Lo que se agrega a las respuestas del propio usuario (/users/me, get-by-username). */
export const profileCompletenessSummary = (user: unknown) => {
  const missing = missingProfileFields(user);
  return {
    profileComplete: Boolean(user) && missing.length === 0,
    missingProfileFields: missing,
  };
};
