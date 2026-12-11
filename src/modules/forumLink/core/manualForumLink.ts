/**
 * Vínculo MANUAL cuenta de la app ↔ miembro del foro (por id_member), para el panel
 * (POST /admin/members/by-app-user/:id/forum-link) y el CLI (forumLinkBackfill --link).
 *
 * Lo decide una persona que verificó que es la misma persona: acá no se mira ni el
 * username ni el email (el foro no verifica el email al registrarse). Solo se exige:
 * - ids bien formados (enteros positivos);
 * - la cuenta existe; el miembro existe, está activado (is_activated = 1) y tiene
 *   date_registered (se guarda para detectar un id reusado);
 * - ni la cuenta ni el miembro tienen ya un vínculo (y el índice único de la tabla
 *   resuelve la carrera entre dos pedidos simultáneos).
 */
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import { ForumLink, ForumMember, validMemberId } from "./forumLinkPolicy.js";
import type { IForumLinkRepository } from "../infrastructure/forumLinkRepository.js";

export type ManualLinkReason =
  | "bad-app-user-id"
  | "bad-member-id"
  | "user-not-found"
  | "member-not-found"
  | "member-inactive"
  | "user-already-linked"
  | "member-already-linked"
  | "link-changed"
  | "not-linked"
  | "forum-unavailable";

const ERRORS: Record<ManualLinkReason, { code: string; status: number; msg: string }> = {
  "bad-app-user-id": { code: ERROR_CODES.LNK_INVALID_ID, status: 400, msg: "Id de cuenta de la app inválido" },
  "bad-member-id": { code: ERROR_CODES.LNK_INVALID_ID, status: 400, msg: "id_member del foro inválido" },
  "user-not-found": { code: ERROR_CODES.LNK_USER_NOT_FOUND, status: 404, msg: "No existe esa cuenta de la app" },
  "member-not-found": { code: ERROR_CODES.LNK_MEMBER_NOT_FOUND, status: 404, msg: "No existe ese miembro del foro" },
  "member-inactive": {
    code: ERROR_CODES.LNK_MEMBER_INACTIVE,
    status: 409,
    msg: "El miembro del foro no está activado",
  },
  "user-already-linked": {
    code: ERROR_CODES.LNK_USER_ALREADY_LINKED,
    status: 409,
    msg: "La cuenta de la app ya está vinculada a un miembro del foro",
  },
  "member-already-linked": {
    code: ERROR_CODES.LNK_MEMBER_ALREADY_LINKED,
    status: 409,
    msg: "Ese miembro del foro ya está vinculado a otra cuenta",
  },
  "link-changed": {
    code: ERROR_CODES.LNK_CHANGED,
    status: 409,
    msg: "El vínculo cambió mientras tanto. Recargá y volvé a intentar.",
  },
  "not-linked": { code: ERROR_CODES.LNK_NOT_LINKED, status: 404, msg: "La cuenta no tiene vínculo con el foro" },
  "forum-unavailable": {
    code: ERROR_CODES.LNK_FORUM_UNAVAILABLE,
    status: 503,
    msg: "No se pudo consultar la base del foro",
  },
};

export class ForumLinkError extends CodedError {
  constructor(public readonly reason: ManualLinkReason) {
    super(ERRORS[reason].code, ERRORS[reason].msg, ERRORS[reason].status, "ForumLinkError");
  }
}

/** Mismo formato que un id_member: entero positivo (número o texto de dígitos). */
export const validAppUserId = validMemberId;

export interface ManualLinkUser {
  id: number;
  username: string | null;
  status: boolean | null;
}

export interface ManualLinkDeps {
  findUser: (appUserId: number) => Promise<ManualLinkUser | null>;
  /** null si no existe; lanza si la base del foro no responde. */
  findMember: (idMember: number) => Promise<ForumMember | null>;
  links: Pick<IForumLinkRepository, "findByMember" | "findByUsers">;
}

export const parseIds = (rawAppUserId: unknown, rawMemberId: unknown): { appUserId: number; memberId: number } => {
  const appUserId = validAppUserId(rawAppUserId);
  if (appUserId === null) throw new ForumLinkError("bad-app-user-id");
  const memberId = validMemberId(rawMemberId);
  if (memberId === null) throw new ForumLinkError("bad-member-id");
  return { appUserId, memberId };
};

/** Miembro del foro por id; ForumLinkError si no existe o la base no responde. */
export const loadMember = async (deps: Pick<ManualLinkDeps, "findMember">, memberId: number): Promise<ForumMember> => {
  let member: ForumMember | null;
  try {
    member = await deps.findMember(memberId);
  } catch {
    throw new ForumLinkError("forum-unavailable");
  }
  if (!member || member.idMember !== memberId) throw new ForumLinkError("member-not-found");
  // Sin date_registered no se podría detectar un id reusado más adelante.
  if (!(Number(member.registeredAt) > 0)) throw new ForumLinkError("member-not-found");
  return member;
};

export const memberIsActive = (member: ForumMember): boolean => Number(member.isActivated) === 1;

/**
 * Valida un vínculo manual. Devuelve lo que hay que guardar; lanza ForumLinkError con
 * el motivo si no se puede. No escribe nada.
 */
export const checkManualLink = async (
  deps: ManualLinkDeps,
  rawAppUserId: unknown,
  rawMemberId: unknown,
): Promise<{ user: ManualLinkUser; member: ForumMember; link: ForumLink }> => {
  const { appUserId, memberId } = parseIds(rawAppUserId, rawMemberId);
  const user = await deps.findUser(appUserId);
  if (!user || Number(user.id) !== appUserId) throw new ForumLinkError("user-not-found");
  const member = await loadMember(deps, memberId);
  if (!memberIsActive(member)) throw new ForumLinkError("member-inactive");
  const [byUser, byMember] = await Promise.all([
    deps.links.findByUsers([appUserId]),
    deps.links.findByMember(memberId),
  ]);
  if (byUser.has(appUserId)) throw new ForumLinkError("user-already-linked");
  if (byMember) throw new ForumLinkError("member-already-linked");
  return {
    user,
    member,
    link: { appUserId, forumMemberId: memberId, forumRegisteredAt: Number(member.registeredAt) },
  };
};

/** Email enmascarado para mostrar en el panel: "juan@gmail.com" → "j***@g***.com". */
export const maskEmail = (value: unknown): string => {
  const email = typeof value === "string" ? value.trim() : "";
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return email ? "***" : "";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  const tld = dot > 0 ? domain.slice(dot) : "";
  const safeTld = /^\.[A-Za-z]{2,10}$/.test(tld) ? tld : "";
  return `${local[0]}***@${dot > 0 ? domain[0] : ""}***${safeTld}`;
};

/** Lo que el panel puede ver de un miembro del foro (sin el email completo). */
export interface ForumMemberView {
  idMember: number;
  memberName: string;
  /** ISO 8601 o null. */
  registeredAt: string | null;
  active: boolean;
  emailMasked: string;
}

export const forumMemberView = (member: ForumMember): ForumMemberView => {
  const reg = Number(member.registeredAt);
  return {
    idMember: Number(member.idMember),
    memberName: String(member.memberName ?? "").slice(0, 80),
    registeredAt: Number.isFinite(reg) && reg > 0 ? new Date(reg * 1000).toISOString() : null,
    active: memberIsActive(member),
    emailMasked: maskEmail(member.email),
  };
};
