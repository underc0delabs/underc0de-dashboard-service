import { createHash } from "node:crypto";

export const MAX_URL_LENGTH = 2048;

/**
 * URL que se puede pedir para la vista previa: http/https, puerto 80 o 443 (o el de
 * siempre), sin usuario ni contraseña, de hasta 2048 caracteres y con un host. Devuelve
 * la URL normalizada (sin #fragmento) o null. No resuelve DNS: eso se hace al conectar.
 */
export const normalizePreviewUrl = (raw: unknown): URL | null => {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port !== "" && url.port !== "80" && url.port !== "443") return null;
  if (!url.hostname) return null;
  url.hash = "";
  if (url.href.length > MAX_URL_LENGTH) return null;
  return url;
};

export const urlHash = (url: URL): string => createHash("sha256").update(url.href).digest("hex");

/** Puerto efectivo de la URL (ya validada). */
export const effectivePort = (url: URL): number =>
  url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;

/** Host sin corchetes: "[::1]" → "::1". */
export const bareHostname = (url: URL): string => url.hostname.replace(/^\[(.*)\]$/, "$1");
