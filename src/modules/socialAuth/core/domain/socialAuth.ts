import { CodedError, ERROR_CODES } from "../../../../helpers/errorCodes.js";

export type SocialProvider = "google" | "apple";

export const SOCIAL_PROVIDERS: SocialProvider[] = ["google", "apple"];

export const isSocialProvider = (value: unknown): value is SocialProvider =>
  typeof value === "string" && (SOCIAL_PROVIDERS as string[]).includes(value);

/** Lo que sale de un ID token ya verificado (firma, emisor, audiencia y vencimiento). */
export type VerifiedSocialIdentity = {
  provider: SocialProvider;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  givenName?: string | null;
  familyName?: string | null;
  picture?: string | null;
};

export interface ISocialTokenVerifier {
  /** Lanza SocialAuthError(SSO_INVALID_TOKEN) si el token no es válido. */
  verify(idToken: string, options?: { nonce?: string | null }): Promise<VerifiedSocialIdentity>;
}

/** Datos para prellenar el alta (cuenta del foro o de la app). */
export type SocialProfileHint = {
  email: string;
  suggestedUsername: string;
  name: string | null;
  lastname: string | null;
  avatar: string | null;
};

export class SocialAuthError extends CodedError {
  constructor(
    code: string,
    message: string,
    status: number,
    /** Lo que se devuelve en `result` (por ejemplo, el prellenado del alta). */
    public readonly result: unknown = null,
  ) {
    super(code, message, status, "SocialAuthError");
  }
}

export const signupRequired = (hint: SocialProfileHint) =>
  new SocialAuthError(
    ERROR_CODES.SSO_NO_FORUM_ACCOUNT,
    "No hay una cuenta de la comunidad con ese email. Creala para seguir.",
    404,
    hint,
  );

const cleanName = (value: unknown, max = 25): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed ? trimmed.slice(0, max) : null;
};

export const normalizeNamePart = cleanName;

/**
 * Nick sugerido para el foro a partir del email (o del nombre). Respeta las
 * reglas de api-foro (validateMemberName): 3 a 25 caracteres, sin < > & " ' = \,
 * sin espacios al borde y no solo números. Si está tomado, el foro devuelve 409
 * y la app deja editarlo.
 */
export const suggestForumUsername = (
  email: string | null | undefined,
  givenName?: string | null,
): string => {
  const local = String(email ?? "").split("@")[0] ?? "";
  const fromEmail = local.replace(/[^A-Za-z0-9_.-]/g, "");
  const fromName = String(givenName ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9_.-]/g, "");
  // Los emails de "Ocultar mi email" de Apple son aleatorios: mejor el nombre.
  const isAppleRelay = /@privaterelay\.appleid\.com$/i.test(String(email ?? ""));
  let base = (isAppleRelay && fromName.length >= 3 ? fromName : fromEmail || fromName).slice(0, 20);
  if (base.length < 3) base = `${base}user`.slice(0, 20);
  if (/^\d+$/.test(base)) base = `u${base}`.slice(0, 20);
  return base;
};
