/**
 * Vínculo cuenta de la app ↔ cuenta del foro (SMF), por id_member.
 *
 * Por qué: el foro registra cuentas al instante y sin verificar el email
 * (registration_method = 0). Antes la app reconocía al dueño de una cuenta por el
 * email o el username del foro, así que alguien podía registrar en el foro un email o
 * un nombre libre (por ejemplo, el de una cuenta del foro borrada) que coincidiera con
 * una cuenta de la app y entrar como esa persona.
 *
 * Ahora:
 * - Una cuenta vinculada solo la abre SU miembro del foro (id_member + date_registered,
 *   que detecta un id reusado después de borrar al miembro).
 * - Una cuenta sin vínculo se vincula la primera vez con un miembro del foro que:
 *   - se registró ANTES que la cuenta de la app (con margen) y coincide en username o
 *     email; o
 *   - se registró después (cuentas dadas de alta desde el panel, que la persona recién
 *     crea en el foro) y coincide en username Y email.
 *   Así un miembro nuevo con solo el nombre o solo el email de otra cuenta no entra.
 *   Riesgo que queda: alguien que conozca username y email de una cuenta del panel
 *   todavía no usada. Se cierra del todo verificando el email del foro.
 *
 * Lógica pura (sin I/O) para poder testearla.
 */

/** Margen entre el alta en el foro y el alta en la app (relojes, alta encadenada). */
export const LINK_GRACE_SECONDS = 60 * 60;

export interface ForumMember {
  idMember: number;
  memberName: string;
  email: string;
  /** date_registered (segundos). */
  registeredAt: number;
}

export interface AppUserCandidate {
  id: number;
  username: string | null;
  email: string | null;
  status: boolean | null;
  /** Alta de la cuenta de la app (ms). */
  createdAtMs: number;
}

export interface ForumLink {
  appUserId: number;
  forumMemberId: number;
  forumRegisteredAt: number;
}

export type LinkDecision =
  | { kind: "linked"; appUserId: number }
  | { kind: "link"; appUserId: number }
  | { kind: "none"; reason: NoLinkReason };

export type NoLinkReason =
  | "bad-member-id"
  | "reused-member-id"
  | "member-gone"
  | "forum-unavailable"
  | "no-candidate"
  | "candidate-linked-elsewhere"
  | "member-newer-than-account";

export const sameText = (a: unknown, b: unknown): boolean =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.trim() !== "" &&
  a.trim().toLowerCase() === b.trim().toLowerCase();

export const validMemberId = (value: unknown): number | null => {
  const n = typeof value === "string" && /^\d{1,10}$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** El miembro del foro corresponde a la cuenta de la app por username o email. */
export const memberMatchesUser = (member: ForumMember, user: AppUserCandidate): boolean =>
  sameText(member.memberName, user.username) || sameText(member.email, user.email);

/** Coincide en username Y email (exigido si el miembro es posterior a la cuenta). */
export const memberMatchesUserFully = (member: ForumMember, user: AppUserCandidate): boolean =>
  sameText(member.memberName, user.username) && sameText(member.email, user.email);

/** El miembro ya existía cuando se creó la cuenta de la app (con margen). */
export const memberPredatesUser = (member: ForumMember, user: AppUserCandidate): boolean => {
  const reg = Number(member.registeredAt);
  const created = Number(user.createdAtMs);
  if (!Number.isFinite(reg) || reg <= 0 || !Number.isFinite(created) || created <= 0) return false;
  return reg <= Math.floor(created / 1000) + LINK_GRACE_SECONDS;
};

/**
 * Decide a qué cuenta de la app entra un miembro del foro.
 *
 * @param memberId     id_member del token del foro (ya verificado).
 * @param member       el miembro leído de la base del foro; null si no existe,
 *                     undefined si la base no respondió.
 * @param memberLink   el vínculo de ese id_member, si hay.
 * @param candidates   cuentas posibles, en orden de preferencia (la que pide la app con
 *                     X-User-Id, la del email, la del username).
 * @param linkOfUser   vínculo existente de cada candidata (por appUserId).
 */
export const decideForumLink = (input: {
  memberId: number | null;
  member: ForumMember | null | undefined;
  memberLink: ForumLink | null;
  candidates: AppUserCandidate[];
  linkOfUser: Map<number, ForumLink>;
}): LinkDecision => {
  const { memberId, member, memberLink, candidates, linkOfUser } = input;
  if (memberId === null) return { kind: "none", reason: "bad-member-id" };

  if (memberLink) {
    // Si la base del foro no responde se confía en el vínculo (el token ya está
    // firmado por el foro); si responde y la fecha de alta no coincide, el id se reusó.
    if (member === null) return { kind: "none", reason: "member-gone" };
    if (
      member &&
      memberLink.forumRegisteredAt > 0 &&
      member.registeredAt > 0 &&
      member.registeredAt !== memberLink.forumRegisteredAt
    ) {
      return { kind: "none", reason: "reused-member-id" };
    }
    return { kind: "linked", appUserId: memberLink.appUserId };
  }

  // Vincular por primera vez exige leer el miembro (nombre, email, fecha de alta).
  if (!member || member.idMember !== memberId) return { kind: "none", reason: "forum-unavailable" };

  let reason: NoLinkReason = "no-candidate";
  const seen = new Set<number>();
  for (const user of candidates) {
    if (!user || seen.has(user.id)) continue;
    seen.add(user.id);
    if (user.status === false || !memberMatchesUser(member, user)) continue;
    if (linkOfUser.has(user.id)) {
      reason = "candidate-linked-elsewhere";
      continue;
    }
    if (!memberPredatesUser(member, user) && !memberMatchesUserFully(member, user)) {
      reason = "member-newer-than-account";
      continue;
    }
    return { kind: "link", appUserId: user.id };
  }
  return { kind: "none", reason };
};

/**
 * Vinculación inicial (backfill) de una cuenta, con la misma regla que el login: un
 * miembro anterior a la cuenta que coincide en username o email, o uno posterior que
 * coincide en los dos. Solo se vincula si hay exactamente uno; si no, queda sin
 * vínculo y se decide en el próximo login.
 */
export const backfillChoice = (
  user: AppUserCandidate,
  byName: ForumMember | null,
  byEmail: ForumMember | null,
): { member: ForumMember } | { member: null; reason: "none" | "ambiguous" | "member-newer" } => {
  const options = [byName, byEmail].filter((m): m is ForumMember => m !== null);
  const distinct = [...new Map(options.map((m) => [m.idMember, m])).values()];
  if (distinct.length === 0) return { member: null, reason: "none" };
  const ok = distinct.filter((m) => memberPredatesUser(m, user) || memberMatchesUserFully(m, user));
  if (ok.length === 1) return { member: ok[0] };
  return { member: null, reason: ok.length === 0 ? "member-newer" : "ambiguous" };
};
