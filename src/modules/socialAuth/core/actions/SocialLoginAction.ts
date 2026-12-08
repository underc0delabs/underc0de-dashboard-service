import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { normalizeExternalAvatar } from "../../../../helpers/externalAvatar.js";
import type { ForumMemberRow } from "../../../../helpers/forumSmfDb.js";
import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import type { ISaveUserAction } from "../../../users/core/actions/SaveUserAction.js";
import { profileCompletenessSummary } from "../../../users/core/domain/profileCompleteness.js";
import {
  ISocialTokenVerifier,
  normalizeNamePart,
  SocialAuthError,
  SocialProvider,
  signupRequired,
  suggestForumUsername,
} from "../domain/socialAuth.js";

export type SocialLoginInput = {
  provider: SocialProvider;
  idToken: string;
  /** Apple: nonce original (el token trae su SHA-256). */
  nonce?: string | null;
  /** Apple solo manda el nombre la primera vez y del lado del cliente. */
  givenName?: string | null;
  familyName?: string | null;
};

export type SocialLoginResult = {
  /** Token del foro: la misma sesión que deja el login con usuario y contraseña. */
  token: string;
  jwt: string;
  provider: SocialProvider;
  email: string;
  memberName: string;
  idMember: number;
  appUser: { id: number | string; username: string; profileComplete: boolean } | null;
  appUserCreated: boolean;
  profileHint: { name: string | null; lastname: string | null; avatar: string | null };
};

export interface ISocialLoginDeps {
  verifiers: Partial<Record<SocialProvider, ISocialTokenVerifier>>;
  isEnabled: (provider: SocialProvider) => boolean;
  forumMembers: {
    findByEmail: (email: string) => Promise<ForumMemberRow | null>;
    isBanned: (member: ForumMemberRow) => Promise<boolean>;
  };
  issueForumToken: (member: ForumMemberRow) => Promise<string>;
  userRepository: Pick<
    IUserRepository,
    "getOneByEmailIgnoreCase" | "getOneByUsernameIgnoreCase" | "edit"
  >;
  saveUser: ISaveUserAction;
}

export interface ISocialLoginAction {
  execute: (input: SocialLoginInput) => Promise<SocialLoginResult>;
}

/**
 * Login con Google / Apple.
 *
 * Toda cuenta nace en el foro, así que el proveedor solo prueba la identidad
 * (email verificado) y se entra a la cuenta del foro con ese email:
 *   1. Se verifica el ID token (firma, emisor, audiencia, vencimiento).
 *   2. Se busca el miembro del foro por email (base SMF).
 *      - No existe: 404 UC-SSO-004 con datos para crearla; la app la crea con
 *        api-foro?action=register desde el teléfono y vuelve a llamar acá.
 *      - Baneado o sin activar: 403 UC-SSO-005 (misma regla que el login del foro).
 *   3. Se emite un token del foro (mismo formato y secreto que api-foro): la app
 *      queda con la misma sesión que si hubiera entrado con contraseña.
 *   4. Si no hay cuenta de la app y tenemos nombre y apellido, se crea al toque
 *      (alta mínima) con el avatar del foro o del proveedor.
 */
export const SocialLoginAction = (deps: ISocialLoginDeps): ISocialLoginAction => ({
  async execute(input) {
    const { provider } = input;
    if (!deps.isEnabled(provider) || !deps.verifiers[provider]) {
      throw new SocialAuthError(
        ERROR_CODES.SSO_DISABLED,
        "Este método de ingreso no está disponible.",
        404,
      );
    }
    const idToken = typeof input.idToken === "string" ? input.idToken.trim() : "";
    if (!idToken) {
      throw new SocialAuthError(ERROR_CODES.SSO_INVALID_TOKEN, "Falta el token del proveedor.", 400);
    }

    const identity = await deps.verifiers[provider]!.verify(idToken, { nonce: input.nonce });
    const email = identity.email?.trim().toLowerCase() ?? "";
    if (!email || !identity.emailVerified) {
      throw new SocialAuthError(
        ERROR_CODES.SSO_EMAIL_NOT_VERIFIED,
        "Tu cuenta no tiene un email verificado. Entrá con tu usuario del foro.",
        403,
      );
    }

    const name = normalizeNamePart(identity.givenName) ?? normalizeNamePart(input.givenName);
    const lastname = normalizeNamePart(identity.familyName) ?? normalizeNamePart(input.familyName);
    const providerAvatar = normalizeExternalAvatar(identity.picture);

    let member: ForumMemberRow | null;
    try {
      member = await deps.forumMembers.findByEmail(email);
    } catch (error) {
      console.error("[SocialLogin] No se pudo consultar el foro:", (error as Error)?.message ?? error);
      throw new SocialAuthError(
        ERROR_CODES.SSO_FORUM_UNAVAILABLE,
        "No pudimos verificar tu cuenta del foro. Probá en un rato.",
        503,
      );
    }

    if (!member) {
      throw signupRequired({
        email,
        suggestedUsername: suggestForumUsername(email, name),
        name,
        lastname,
        avatar: providerAvatar,
      });
    }

    // is_activated 1 = activa. Las sin activar (0), pendientes (3) o baneadas
    // (>= 10) no entran por acá: sin activar el email del foro no está probado.
    if (member.isActivated !== 1 || (await deps.forumMembers.isBanned(member))) {
      throw new SocialAuthError(
        ERROR_CODES.SSO_FORUM_ACCOUNT_BLOCKED,
        "Tu cuenta del foro no está habilitada para ingresar.",
        403,
      );
    }

    const token = await deps.issueForumToken(member);
    const forumAvatar = normalizeExternalAvatar(member.avatar);
    const avatar = forumAvatar ?? providerAvatar;

    let appUser: any =
      (await deps.userRepository.getOneByEmailIgnoreCase(member.email || email)) ??
      (member.memberName
        ? await deps.userRepository.getOneByUsernameIgnoreCase(member.memberName)
        : null);
    let appUserCreated = false;

    if (!appUser && name && lastname) {
      try {
        appUser = await deps.saveUser.execute(
          {
            username: member.memberName,
            name,
            lastname,
            email: member.email || email,
            idNumber: String(member.idMember),
          } as any,
          {
            auth: {
              isNewUser: true,
              email: member.email || email,
              memberName: member.memberName,
              forumAvatar: avatar,
            },
          },
        );
        appUserCreated = true;
      } catch (error) {
        // Si falla (p. ej. carrera con otro alta) la app muestra el alta mínima.
        console.warn("[SocialLogin] No se pudo crear la cuenta de la app:", (error as Error)?.message ?? error);
        appUser = null;
      }
    } else if (appUser && !appUser.avatar && avatar) {
      // Cuenta existente sin foto: se precarga, sin pisar una elegida.
      try {
        await deps.userRepository.edit({ avatar } as any, String(appUser.id));
        appUser = { ...appUser, avatar };
      } catch {
        // no es crítico
      }
    }

    return {
      token,
      jwt: token,
      provider,
      email,
      memberName: member.memberName,
      idMember: member.idMember,
      appUser: appUser
        ? {
            id: appUser.id,
            username: appUser.username,
            profileComplete: profileCompletenessSummary(appUser).profileComplete,
          }
        : null,
      appUserCreated,
      profileHint: { name, lastname, avatar },
    };
  },
});
