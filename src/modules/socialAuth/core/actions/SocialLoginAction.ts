import { ERROR_CODES } from "../../../../helpers/errorCodes.js";
import { normalizeExternalAvatar } from "../../../../helpers/externalAvatar.js";
import { ForumEmailAmbiguousError, type ForumMemberRow } from "../../../../helpers/forumSmfDb.js";
import type { IUserRepository } from "../../../users/core/repository/IMongoUserRepository.js";
import type { ISaveUserAction } from "../../../users/core/actions/SaveUserAction.js";
import { profileCompletenessSummary } from "../../../users/core/domain/profileCompleteness.js";
import type { ISocialIdentityRepository, SocialIdentityLink } from "../domain/socialIdentity.js";
import {
  isForumEmailVerified,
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
  /**
   * "login" (por defecto): entrar con Google/Apple. Nunca usa una sesión del
   * foro, aunque el cliente la mande: vincular no puede pasar de costado.
   * "link": flujo explícito de vincular (POST /auth/sso/:provider/link), justo
   * después de entrar con usuario y contraseña. Exige `forumSession`.
   */
  mode?: "login" | "link";
  /**
   * Solo en modo "link": sesión del foro de un login con contraseña recién
   * hecho (Authorization). Vincula la cuenta de Google/Apple a esa cuenta del
   * foro cuando no se puede por email (email sin verificar, otro email, relay de Apple).
   */
  forumSession?: string | null;
};

export type SocialLoginResult = {
  /** Token del foro: la misma sesión que deja el login con usuario y contraseña. */
  token: string;
  jwt: string;
  provider: SocialProvider;
  email: string;
  memberName: string;
  idMember: number;
  /** "email" | "password" | "signup" si se vinculó en este pedido; null si ya estaba vinculada. */
  linkedVia: SocialIdentityLink["linkedVia"] | null;
  appUser: { id: number | string; username: string; profileComplete: boolean } | null;
  appUserCreated: boolean;
  profileHint: { name: string | null; lastname: string | null; avatar: string | null };
};

export interface ISocialLoginDeps {
  verifiers: Partial<Record<SocialProvider, ISocialTokenVerifier>>;
  isEnabled: (provider: SocialProvider) => boolean;
  forumMembers: {
    /** Lanza ForumEmailAmbiguousError si hay más de un miembro con ese email. */
    findByEmail: (email: string) => Promise<ForumMemberRow | null>;
    findById: (idMember: number) => Promise<ForumMemberRow | null>;
    /** Estado del email según api-foro; lanza si no se puede leer. */
    emailVerification: (idMember: number) => Promise<{ email: string; verified: boolean } | null>;
    isBanned: (member: ForumMemberRow) => Promise<boolean>;
  };
  identities: ISocialIdentityRepository;
  /** Valida la sesión del foro para vincular (reciente y con el formato de api-foro). */
  verifyForumSession: (token: string) => { idMember: number } | null;
  issueForumToken: (member: ForumMemberRow) => Promise<string>;
  issueRegistrationProof: (input: { email: string; provider: SocialProvider }) => string;
  /**
   * Segundos (opcional): las altas del foro sin registro de api-foro hechas
   * desde esta fecha cuentan como email probado. Solo si el foro activa la
   * activación por email (registration_method = 1). Sin valor: ninguna.
   */
  trustForumEmailsSince?: number | null;
  userRepository: Pick<IUserRepository, "getOneByEmailIgnoreCase" | "edit">;
  saveUser: ISaveUserAction;
}

export interface ISocialLoginAction {
  execute: (input: SocialLoginInput) => Promise<SocialLoginResult>;
}

const forumUnavailable = (error: unknown) => {
  console.error("[SocialLogin] No se pudo consultar el foro:", (error as Error)?.message ?? error);
  return new SocialAuthError(
    ERROR_CODES.SSO_FORUM_UNAVAILABLE,
    "No pudimos verificar tu cuenta del foro. Probá en un rato.",
    503,
  );
};

const emailUnverified = () =>
  new SocialAuthError(
    ERROR_CODES.SSO_FORUM_EMAIL_UNVERIFIED,
    "Ya hay una cuenta del foro con tu email, pero todavía no podemos asociarla. Entrá una vez con tu usuario y contraseña del foro para vincularla.",
    409,
  );

const blocked = () =>
  new SocialAuthError(
    ERROR_CODES.SSO_FORUM_ACCOUNT_BLOCKED,
    "Tu cuenta del foro no está habilitada para ingresar.",
    403,
  );

/**
 * Login con Google / Apple.
 *
 * Toda cuenta nace en el foro; el proveedor prueba la identidad y se entra a
 * la cuenta del foro vinculada:
 *   1. Se verifica el ID token (firma, emisor, audiencia, vencimiento, nonce).
 *   2. Vínculo ya hecho (provider + sub, en "SocialIdentities"): se entra a ese miembro.
 *   3. Modo "link" (flujo explícito de vincular, con la sesión del foro de un
 *      login con contraseña recién hecho): se vincula a ese miembro. Tener la
 *      contraseña y la cuenta de Google/Apple a la vez prueba que es la misma
 *      persona. Si la cuenta de Google/Apple ya está vinculada a OTRO miembro:
 *      409 UC-SSO-010 (no se cambia ni se entra a la otra). En modo "login"
 *      la sesión del foro se ignora siempre.
 *   4. Si no, por email: solo con email verificado por el proveedor, que
 *      coincida con el de un único miembro y que ese email del foro esté probado
 *      por nosotros (alta con la prueba del login social; ver
 *      isForumEmailVerified). Las altas web y las cuentas viejas no lo están
 *      (el foro no pide activación por email): 409 UC-SSO-007 y se vinculan
 *      una vez con contraseña (paso 3), después entran por el paso 2. Así nadie entra a una cuenta del foro registrada con un
 *      email ajeno, ni la víctima cae en una cuenta preparada por otro.
 *      - No existe: 404 UC-SSO-004 con datos para crearla y la prueba firmada
 *        del email; la app la crea con api-foro?action=register y vuelve a llamar.
 *   5. Baneado o sin activar: 403 UC-SSO-005 (en todos los caminos).
 *   6. Se emite un token del foro (mismo formato y secreto que api-foro).
 *   7. Si no hay cuenta de la app y tenemos nombre y apellido, se crea al toque.
 *
 * Nunca se usa un email o nombre que mande la app en lugar del token: la app
 * solo aporta el nombre de Apple (Apple no lo pone en el token).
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
    if (!idToken || idToken.length > 8192) {
      throw new SocialAuthError(ERROR_CODES.SSO_INVALID_TOKEN, "Falta el token del proveedor.", 400);
    }

    const identity = await deps.verifiers[provider]!.verify(idToken, { nonce: input.nonce });
    const email = identity.email?.trim().toLowerCase() ?? "";
    const emailVerified = Boolean(email) && identity.emailVerified;

    // Google trae el nombre en el token; el de la app solo cuenta para Apple.
    const clientNames = provider === "apple";
    const name =
      normalizeNamePart(identity.givenName) ?? (clientNames ? normalizeNamePart(input.givenName) : null);
    const lastname =
      normalizeNamePart(identity.familyName) ?? (clientNames ? normalizeNamePart(input.familyName) : null);
    const providerAvatar = normalizeExternalAvatar(identity.picture);

    let member: ForumMemberRow | null = null;
    let linkedVia: SocialIdentityLink["linkedVia"] | null = null;

    // Modo "link": la sesión se valida antes que nada; sin ella no hay vínculo.
    const linking = input.mode === "link";
    let linkSession: { idMember: number } | null = null;
    if (linking) {
      linkSession = input.forumSession ? deps.verifyForumSession(input.forumSession) : null;
      if (!linkSession) {
        throw new SocialAuthError(
          ERROR_CODES.SSO_LINK_SESSION_INVALID,
          "Para vincular, volvé a entrar con tu usuario y contraseña del foro.",
          401,
        );
      }
    }

    // 2. Vínculo existente.
    let existing: Awaited<ReturnType<ISocialIdentityRepository["findBySubject"]>> = null;
    try {
      existing = await deps.identities.findBySubject(provider, identity.subject);
      if (existing) {
        member = await deps.forumMembers.findById(existing.forumMemberId);
        // El miembro ya no existe (borrado) o el id es de otro (reusado): no se reasigna solo.
        if (!member || Number(member.registeredAt ?? 0) !== Number(existing.forumRegisteredAt)) {
          console.warn("[SocialLogin] Vínculo a un miembro que ya no es el mismo:", existing.forumMemberId);
          throw blocked();
        }
      }
    } catch (error) {
      if (error instanceof SocialAuthError) throw error;
      throw forumUnavailable(error);
    }

    // 3. Vincular con la sesión de un login con contraseña recién hecho.
    if (linking && linkSession) {
      if (member) {
        if (member.idMember !== linkSession.idMember) {
          throw new SocialAuthError(
            ERROR_CODES.SSO_ALREADY_LINKED,
            "Esta cuenta ya está vinculada a otra cuenta del foro.",
            409,
          );
        }
        // Ya estaba vinculada a esta misma cuenta: nada que cambiar.
      } else {
        try {
          member = await deps.forumMembers.findById(linkSession.idMember);
        } catch (error) {
          throw forumUnavailable(error);
        }
        if (!member) throw blocked();
        linkedVia = "password";
      }
    }

    // 4. Por email.
    if (!member) {
      if (!emailVerified) {
        throw new SocialAuthError(
          ERROR_CODES.SSO_EMAIL_NOT_VERIFIED,
          "Tu cuenta no tiene un email verificado. Entrá con tu usuario del foro.",
          403,
        );
      }
      let verification: { email: string; verified: boolean } | null = null;
      try {
        member = await deps.forumMembers.findByEmail(email);
        if (member) verification = await deps.forumMembers.emailVerification(member.idMember);
      } catch (error) {
        if (error instanceof ForumEmailAmbiguousError) throw emailUnverified();
        throw forumUnavailable(error);
      }
      if (!member) {
        throw signupRequired(
          {
            email,
            suggestedUsername: suggestForumUsername(email, name),
            name,
            lastname,
            avatar: providerAvatar,
          },
          deps.issueRegistrationProof({ email, provider }),
        );
      }
      if (
        !isForumEmailVerified(member.email, verification, {
          registeredAt: member.registeredAt,
          trustSince: deps.trustForumEmailsSince ?? null,
        })
      ) {
        throw emailUnverified();
      }
      // Creada desde el login social (prueba de api-foro) u, opcionalmente,
      // alta del foro con activación por email (trustForumEmailsSince).
      linkedVia = verification ? "signup" : "email";
    }

    // 5. is_activated 1 = activa. Sin activar (0, 2), pendientes (3, 4) o
    // baneadas (>= 10) no entran, igual que en el login del foro.
    let banned: boolean;
    try {
      banned = member.isActivated !== 1 || (await deps.forumMembers.isBanned(member));
    } catch (error) {
      throw forumUnavailable(error);
    }
    if (banned) throw blocked();

    try {
      if (linkedVia) {
        await deps.identities.link({
          provider,
          subject: identity.subject,
          forumMemberId: member.idMember,
          forumRegisteredAt: Number(member.registeredAt ?? 0),
          email: email || null,
          linkedVia,
        });
      } else {
        await deps.identities.touch(provider, identity.subject);
      }
    } catch (error) {
      console.error("[SocialLogin] No se pudo guardar el vínculo:", (error as Error)?.message ?? error);
      throw new SocialAuthError(
        ERROR_CODES.SSO_FORUM_UNAVAILABLE,
        "No pudimos completar el ingreso. Probá en un rato.",
        503,
      );
    }

    const token = await deps.issueForumToken(member);
    const forumAvatar = normalizeExternalAvatar(member.avatar);
    const avatar = forumAvatar ?? providerAvatar;

    // Misma cuenta de la app que resuelve el validador con este token (por el
    // email del foro que va adentro), no la del email del proveedor.
    let appUser: any = member.email
      ? await deps.userRepository.getOneByEmailIgnoreCase(member.email)
      : null;
    let appUserCreated = false;

    if (!appUser && member.email && name && lastname) {
      try {
        appUser = await deps.saveUser.execute(
          {
            username: member.memberName,
            name,
            lastname,
            email: member.email,
            idNumber: String(member.idMember),
          } as any,
          {
            auth: {
              isNewUser: true,
              email: member.email,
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
      email: member.email,
      memberName: member.memberName,
      idMember: member.idMember,
      linkedVia,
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
