/**
 * Perfil completo: nombre, apellido, teléfono, fecha de nacimiento, país y
 * provincia cargados con texto (no solo espacios). Se usa para dar chances
 * extra en los sorteos.
 */
export type ProfileCompletenessFields = {
  name?: unknown;
  lastname?: unknown;
  phone?: unknown;
  birthday?: unknown;
  country?: unknown;
  province?: unknown;
};

const hasText = (value: unknown): boolean =>
  typeof value === "string" && value.trim().length > 0;

const hasBirthday = (value: unknown): boolean => {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime());
  }
  if (typeof value === "string" && value.trim().length > 0) {
    return Number.isFinite(new Date(value.trim()).getTime());
  }
  return false;
};

export const isProfileComplete = (
  user: ProfileCompletenessFields | null | undefined,
): boolean => {
  if (!user) {
    return false;
  }
  return (
    hasText(user.name) &&
    hasText(user.lastname) &&
    hasText(user.phone) &&
    hasBirthday(user.birthday) &&
    hasText(user.country) &&
    hasText(user.province)
  );
};
