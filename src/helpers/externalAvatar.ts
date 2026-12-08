/**
 * Avatar que viene de afuera (foro SMF, Google, Apple) para precargar la cuenta
 * de la app. Solo se aceptan URLs absolutas http(s) que entren en la columna
 * (STRING 255): el foro también devuelve nombres de galería o vacío, y una ruta
 * relativa se confundiría con un archivo propio en /uploads (UploadAvatarAction
 * borra el avatar anterior del disco).
 */
export const MAX_AVATAR_LENGTH = 255;

export const normalizeExternalAvatar = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > MAX_AVATAR_LENGTH || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname) return null;
    return value;
  } catch {
    return null;
  }
};

/** true si el avatar es un archivo propio subido a /uploads (se puede borrar del disco). */
export const isLocalUploadPath = (avatar: unknown): boolean =>
  typeof avatar === "string" &&
  /^\/?uploads\//.test(avatar.trim()) &&
  !avatar.includes("..");
