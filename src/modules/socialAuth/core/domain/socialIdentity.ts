import type { SocialProvider } from "./socialAuth.js";

/**
 * Vínculo de una cuenta de Google/Apple (sub del token, que no cambia) con un
 * miembro del foro. Una vez hecho, se entra por el sub y no por el email: si
 * después cambia el email del foro o el de Google/Apple (por ejemplo, "Ocultar
 * mi email" de Apple), no se cae en otra cuenta.
 *
 * linkedVia:
 *   - "email": el email verificado del proveedor coincide con el email probado del foro.
 *   - "password": se vinculó justo después de entrar con usuario y contraseña.
 *   - "signup": la cuenta del foro se creó desde el login social.
 */
export type SocialIdentityLink = {
  provider: SocialProvider;
  subject: string;
  forumMemberId: number;
  /** date_registered del miembro al vincular: si el id se reusara (miembro borrado), no coincide. */
  forumRegisteredAt: number;
  email: string | null;
  linkedVia: "email" | "password" | "signup";
};

export interface ISocialIdentityRepository {
  findBySubject(
    provider: SocialProvider,
    subject: string,
  ): Promise<Pick<
    SocialIdentityLink,
    "provider" | "subject" | "forumMemberId" | "forumRegisteredAt" | "email"
  > | null>;
  /** Idempotente: si ya existe el vínculo (carrera), no hace nada. */
  link(input: SocialIdentityLink): Promise<void>;
  touch(provider: SocialProvider, subject: string): Promise<void>;
}
