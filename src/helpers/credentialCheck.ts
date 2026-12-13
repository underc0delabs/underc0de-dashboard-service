/**
 * Chequeo de contraseña que no revela si la cuenta existe.
 *
 * - Si la cuenta no existe (o no tiene contraseña guardada) se hace igual UN bcrypt
 *   contra un hash fijo del mismo costo (10): el tiempo de respuesta es parecido y no
 *   sirve para enumerar usuarios.
 * - Nunca lanza (bcryptjs tira "Illegal arguments" con un hash roto o una contraseña que
 *   no es string, y un 500 distinto del 401 también delataría la cuenta).
 *
 * El hash es de una cadena aleatoria descartada: ninguna contraseña coincide.
 */
export const DUMMY_BCRYPT_HASH = "$2b$10$ewnxvNaHqrGbPGrHHvxfeuV8Zyux9.H/e/CjdY3.lYCvyhZZkinQe";

const BCRYPT_HASH_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

export const verifyPasswordNoEnumeration = (
  compare: (plain: string, hashed: string) => boolean,
  password: unknown,
  storedHash: unknown,
): boolean => {
  const plain = typeof password === "string" ? password : "";
  const usable = typeof storedHash === "string" && BCRYPT_HASH_RE.test(storedHash);
  let ok = false;
  try {
    ok = compare(plain, usable ? (storedHash as string) : DUMMY_BCRYPT_HASH);
  } catch {
    ok = false;
  }
  return usable && plain.length > 0 && ok === true;
};
