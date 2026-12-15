/**
 * Permisos de lectura de una sección del foro (SMF 2.1), para decidir si un aviso
 * de un tablero privado o PRO se le puede mandar a un destinatario. Lógica pura.
 *
 * Grupos de un miembro: id_group (principal; 0 = miembro común) + additional_groups.
 * No se cuenta el grupo por cantidad de mensajes (id_post_group): ninguna sección
 * privada lo usa y, ante la duda, es mejor no avisar que filtrar.
 *
 * Puede ver la sección si (como en query_see_board de SMF):
 *   - está activo (is_activated = 1: no baneado ni pendiente), y
 *   - es administrador (grupo 1): ve todo; si no,
 *   - ninguno de sus grupos está en deny_member_groups (se aplica siempre, aunque
 *     el foro tenga apagado "deny_boards_access": falla cerrado), y
 *   - alguno de sus grupos está en member_groups.
 * Los moderadores de una sección puntual que no estén en member_groups no reciben
 * avisos de esa sección (falla cerrado).
 */
export const ADMIN_GROUP = 1;
export const REGULAR_MEMBERS_GROUP = 0;

export interface BoardAccessRule {
  /** member_groups de smf_boards. */
  allowGroups: number[];
  /** deny_member_groups de smf_boards. */
  denyGroups: number[];
}

export interface ForumMemberAccess {
  memberId: number;
  /** id_group + additional_groups. */
  groups: number[];
  /** smf_members.is_activated (1 = activo). */
  isActivated: number;
  /** smf_members.date_registered (unix): detecta ids de miembro reusados. */
  registeredAt: number;
}

/** "36,18, -1" → [36, 18, -1]. Ignora lo que no sea un entero. */
export const parseGroupList = (raw: unknown): number[] => {
  const out: number[] = [];
  for (const part of String(raw ?? "").split(",")) {
    const text = part.trim();
    if (!/^-?\d{1,9}$/.test(text)) continue;
    const n = Number(text);
    if (!out.includes(n)) out.push(n);
  }
  return out;
};

export const memberGroupsOf = (idGroup: unknown, additionalGroups: unknown): number[] => {
  const groups = parseGroupList(additionalGroups).filter((g) => g >= 0);
  const primary = Number(idGroup);
  if (Number.isSafeInteger(primary) && primary >= 0 && !groups.includes(primary)) groups.unshift(primary);
  return groups;
};

export const toBoardAccessRule = (memberGroups: unknown, denyMemberGroups: unknown): BoardAccessRule => ({
  allowGroups: parseGroupList(memberGroups),
  denyGroups: parseGroupList(denyMemberGroups),
});

/** Sección visible para cualquier miembro común (lo que ya se avisaba antes). */
export const isPublicBoard = (rule: BoardAccessRule): boolean =>
  rule.allowGroups.includes(REGULAR_MEMBERS_GROUP) && !rule.denyGroups.includes(REGULAR_MEMBERS_GROUP);

export const canMemberSeeBoard = (
  member: ForumMemberAccess | null | undefined,
  rule: BoardAccessRule | null | undefined,
): boolean => {
  if (!member || !rule) return false;
  if (member.isActivated !== 1) return false;
  if (member.groups.includes(ADMIN_GROUP)) return true;
  if (member.groups.some((g) => rule.denyGroups.includes(g))) return false;
  return member.groups.some((g) => rule.allowGroups.includes(g));
};

/**
 * Usuario de la app → miembro del foro, SOLO por ForumAccountLinks y solo si el
 * miembro sigue siendo el mismo (date_registered igual al guardado en el vínculo):
 * un id de miembro borrado y reusado no hereda los avisos privados de otro.
 */
export const linkedMembersByUser = (
  links: Iterable<{ appUserId: number; forumMemberId: number; forumRegisteredAt: number }>,
  members: Map<number, ForumMemberAccess>,
): Map<number, number> => {
  const out = new Map<number, number>();
  for (const link of links) {
    const member = members.get(link.forumMemberId);
    if (!member) continue;
    if (!(Number(link.forumRegisteredAt) > 0) || Number(link.forumRegisteredAt) !== member.registeredAt) continue;
    out.set(link.appUserId, link.forumMemberId);
  }
  return out;
};
