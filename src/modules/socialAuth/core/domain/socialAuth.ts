import { randomBytes } from "crypto";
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

/**
 * Sin cuenta del foro. La app la crea con api-foro?action=register desde el
 * teléfono (el foro limita los registros por IP: desde el servidor serían 3 por
 * hora para todos) y vuelve a llamar con el mismo ID token.
 *
 * `registrationProof` es una prueba firmada (vence en minutos) de que el email
 * ya lo verificó Google/Apple: api-foro la exige para marcar el email de la
 * cuenta nueva como verificado. Sin ella, la cuenta queda "sin verificar" y no
 * se puede entrar con Google/Apple por email (ver isForumEmailVerified).
 *
 * La contraseña sale de acá porque la app no tiene un generador aleatorio
 * seguro; no se guarda en ningún lado y el usuario puede cambiarla con
 * "Olvidé mi contraseña" del foro.
 */
export const signupRequired = (hint: SocialProfileHint, registrationProof: string) =>
  new SocialAuthError(
    ERROR_CODES.SSO_NO_FORUM_ACCOUNT,
    "No hay una cuenta de la comunidad con ese email. Creala para seguir.",
    404,
    { ...hint, forumPassword: randomBytes(16).toString("hex"), registrationProof },
  );

/**
 * ¿Se puede entrar a esta cuenta del foro solo porque Google/Apple prueban su
 * email? Solo si el email del foro lo probamos nosotros:
 *   - Alta por api-foro con la prueba del login social (registro verificado y
 *     con el mismo email que tiene hoy el miembro; si lo cambió, ya no cuenta).
 *   - Cualquier otra cuenta (alta web, cuentas viejas, altas por API sin
 *     prueba) NO: el foro registra sin activación por email
 *     (registration_method = 0), así que su email nunca se probó. Se vincula
 *     una vez entrando con contraseña.
 *
 * `trustSince` (segundos, opcional; SSO_FORUM_EMAIL_VERIFIED_SINCE): si algún
 * día el foro activa la activación por email, las altas sin registro de
 * api-foro hechas desde esa fecha se toman como probadas. Sin configurar: nunca.
 */
export const isForumEmailVerified = (
  memberEmail: string,
  record: { email: string; verified: boolean } | null,
  options: { registeredAt?: number; trustSince?: number | null } = {},
): boolean => {
  if (!record) {
    const since = Number(options.trustSince ?? 0);
    const registeredAt = Number(options.registeredAt ?? 0);
    return since > 0 && registeredAt > 0 && registeredAt >= since;
  }
  return (
    record.verified &&
    record.email.trim().toLowerCase() === String(memberEmail ?? "").trim().toLowerCase()
  );
};

const cleanName = (value: unknown, max = 25): string | null => {
  if (typeof value !== "string") return null;
  // Sin caracteres de control ni de marcado: vienen del token o (Apple) de la app.
  const trimmed = value
    .replace(/[\u0000-\u001f\u007f<>"'`\\]/g, "")
    .trim()
    .replace(/\s+/g, " ");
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
