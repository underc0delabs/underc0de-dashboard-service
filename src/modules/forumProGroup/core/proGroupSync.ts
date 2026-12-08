/**
 * Sincronización del grupo "Underc0de PRO" del foro (SMF) con los usuarios que tienen
 * PRO en la app. Lógica pura: recibe los PRO de la app y las cuentas del foro, y
 * devuelve qué cambiar. Sin I/O, para poder testearla.
 *
 * Seguridad:
 * - Se empareja SOLO por nombre de usuario (el de la cuenta del foro con la que se
 *   entra a la app). Nunca por email: el foro no verifica el email al registrarse, así
 *   que alguien podría crear una cuenta con el email de un PRO para quedarse el grupo.
 * - Si un nombre coincide con más de una cuenta del foro, no se toca: queda informado.
 * - El grupo principal de nadie se cambia para agregar: PRO va como grupo adicional.
 */

export interface AppProUser {
  id: number;
  username: string | null;
}

export interface ForumMemberGroups {
  idMember: number;
  memberName: string;
  idGroup: number;
  additionalGroups: string;
}

export interface MemberGroupChange {
  idMember: number;
  memberName: string;
  action: "add" | "remove";
  appUserId: number | null;
  before: { idGroup: number; additionalGroups: string };
  after: { idGroup: number; additionalGroups: string };
}

export interface ProGroupPlan {
  add: MemberGroupChange[];
  remove: MemberGroupChange[];
  unmatched: AppProUser[];
  ambiguous: Array<{ user: AppProUser; members: string[] }>;
  alreadyInGroup: number;
}

/** Nombre comparable: sin espacios al borde, minúsculas y sin tildes. */
export const normalizeName = (name: string | null | undefined): string =>
  String(name ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();

export const parseGroups = (value: string | null | undefined): number[] =>
  String(value ?? "")
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);

export const isInGroup = (member: ForumMemberGroups, groupId: number): boolean =>
  member.idGroup === groupId || parseGroups(member.additionalGroups).includes(groupId);

const withGroup = (member: ForumMemberGroups, groupId: number) => {
  const groups = parseGroups(member.additionalGroups);
  if (member.idGroup === groupId || groups.includes(groupId)) {
    return { idGroup: member.idGroup, additionalGroups: member.additionalGroups };
  }
  return { idGroup: member.idGroup, additionalGroups: [...groups, groupId].join(",") };
};

const withoutGroup = (member: ForumMemberGroups, groupId: number) => ({
  // Si PRO era el grupo principal, pasa a "Miembro" (0), el grupo base de SMF.
  idGroup: member.idGroup === groupId ? 0 : member.idGroup,
  additionalGroups: parseGroups(member.additionalGroups)
    .filter((g) => g !== groupId)
    .join(","),
});

/**
 * @param proUsers  usuarios con PRO en la app.
 * @param candidates cuentas del foro cuyo nombre coincide con algún PRO (normalizado).
 * @param currentMembers cuentas del foro que hoy están en el grupo.
 */
export const planProGroupSync = (
  proUsers: AppProUser[],
  candidates: ForumMemberGroups[],
  currentMembers: ForumMemberGroups[],
  groupId: number,
): ProGroupPlan => {
  if (!Number.isInteger(groupId) || groupId <= 0) {
    throw new Error("groupId inválido");
  }

  const byName = new Map<string, ForumMemberGroups[]>();
  for (const m of [...candidates, ...currentMembers]) {
    const key = normalizeName(m.memberName);
    if (!key) continue;
    const list = byName.get(key) ?? [];
    if (!list.some((x) => x.idMember === m.idMember)) list.push(m);
    byName.set(key, list);
  }

  const wanted = new Map<number, { member: ForumMemberGroups; appUserId: number }>();
  const unmatched: AppProUser[] = [];
  const ambiguous: ProGroupPlan["ambiguous"] = [];

  for (const user of proUsers) {
    const key = normalizeName(user.username);
    const matches = key ? byName.get(key) ?? [] : [];
    if (matches.length === 0) {
      unmatched.push(user);
    } else if (matches.length > 1) {
      ambiguous.push({ user, members: matches.map((m) => m.memberName) });
    } else {
      wanted.set(matches[0].idMember, { member: matches[0], appUserId: user.id });
    }
  }

  // Cuentas ambiguas: no se agregan ni se quitan (se resuelven a mano).
  const ambiguousIds = new Set(
    ambiguous.flatMap((a) => (byName.get(normalizeName(a.user.username)) ?? []).map((m) => m.idMember)),
  );

  const add: MemberGroupChange[] = [];
  let alreadyInGroup = 0;
  for (const { member, appUserId } of wanted.values()) {
    if (isInGroup(member, groupId)) {
      alreadyInGroup += 1;
      continue;
    }
    add.push({
      idMember: member.idMember,
      memberName: member.memberName,
      action: "add",
      appUserId,
      before: { idGroup: member.idGroup, additionalGroups: member.additionalGroups },
      after: withGroup(member, groupId),
    });
  }

  const remove: MemberGroupChange[] = [];
  for (const member of currentMembers) {
    if (!isInGroup(member, groupId)) continue;
    if (wanted.has(member.idMember) || ambiguousIds.has(member.idMember)) continue;
    remove.push({
      idMember: member.idMember,
      memberName: member.memberName,
      action: "remove",
      appUserId: null,
      before: { idGroup: member.idGroup, additionalGroups: member.additionalGroups },
      after: withoutGroup(member, groupId),
    });
  }

  return { add, remove, unmatched, ambiguous, alreadyInGroup };
};
