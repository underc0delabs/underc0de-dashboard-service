import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

/**
 * Validación de los datos de una cuenta del panel (alta y edición). Mismas reglas que el
 * sistema de gestión en PHP: usuario de 3 a 50 caracteres (letras, números, punto, guion y
 * guion bajo), nombre de hasta 100 y contraseña de al menos 12.
 */
export const USERNAME_RE = /^[a-zA-Z0-9._-]{3,50}$/;
export const NAME_MAX = 100;
export const PASSWORD_MIN = 12;
/** bcrypt solo usa los primeros 72 bytes: más largo se rechaza para que no haya sorpresas. */
export const PASSWORD_MAX_BYTES = 72;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Dominio reservado (RFC 2606): nunca recibe correo. Para cuentas que solo tienen usuario. */
export const PLACEHOLDER_EMAIL_DOMAIN = "gestion.underc0de.invalid";
export const placeholderEmailFor = (username: string): string =>
  `${username.trim().toLowerCase()}@${PLACEHOLDER_EMAIL_DOMAIN}`;
export const isPlaceholderEmail = (email: unknown): boolean =>
  typeof email === "string" && email.toLowerCase().endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`);

const invalid = (msg: string) => new CodedError(ERROR_CODES.ADM_INVALID_INPUT, msg, 400);

export const parseName = (value: unknown): string => {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw invalid("El nombre es obligatorio.");
  if (name.length > NAME_MAX) throw invalid(`El nombre puede tener hasta ${NAME_MAX} caracteres.`);
  return name;
};

/** "" o null → null (sin usuario). */
export const parseUsername = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalid("El usuario no es válido.");
  const username = value.trim();
  if (!username) return null;
  if (!USERNAME_RE.test(username)) {
    throw invalid("El usuario debe tener entre 3 y 50 caracteres (letras, números, punto, guion o guion bajo).");
  }
  return username;
};

/** "" o null → null (sin email). */
export const parseEmail = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalid("El email no es válido.");
  const email = value.trim();
  if (!email) return null;
  if (email.length > 255 || !EMAIL_RE.test(email)) throw invalid("El email no tiene un formato válido.");
  if (isPlaceholderEmail(email)) throw invalid("Ese dominio de email está reservado.");
  return email;
};

export const parseNewPassword = (value: unknown): string => {
  if (typeof value !== "string" || value.length < PASSWORD_MIN) {
    throw invalid(`La contraseña debe tener al menos ${PASSWORD_MIN} caracteres.`);
  }
  if (Buffer.byteLength(value, "utf8") > PASSWORD_MAX_BYTES) {
    throw invalid(`La contraseña puede tener hasta ${PASSWORD_MAX_BYTES} caracteres.`);
  }
  return value;
};

export const parseStatus = (value: unknown): boolean => {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw invalid("El estado no es válido.");
};

export const parseAccesoUcday = (value: unknown): boolean => {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw invalid("El acceso a Underc0de Day no es válido.");
};
