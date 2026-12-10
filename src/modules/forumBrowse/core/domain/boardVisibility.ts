import { plainInline } from "./forumText.js";

/**
 * Qué secciones del foro se pueden mostrar en la app: SOLO las que ve un invitado.
 * La regla se decide acá (servidor) y vale para cualquiera que llame, logueado o no.
 */

export interface RawCategory {
  id: number;
  name: string;
  order: number;
}

export interface RawBoard {
  id: number;
  categoryId: number;
  parentId: number;
  order: number;
  name: string;
  description: string;
  memberGroups: string;
  /** SMF 2.1: grupos con acceso denegado (puede faltar en esquemas viejos). */
  denyMemberGroups: string;
  redirect: string;
  numTopics: number;
  numPosts: number;
  /** Perfil de permisos de la sección (smf_boards.id_profile). */
  profileId: number;
}

/** Fila de smf_board_permissions para el grupo 0 (miembros comunes). */
export interface RawBoardPermission {
  profileId: number;
  permission: string;
  /** 1 = concedido, 0 = denegado. */
  addDeny: number;
}

export interface BoardNode {
  id: number;
  name: string;
  description: string;
  topics: number;
  posts: number;
  /** Pista para la app: un miembro común puede abrir temas acá (el foro valida de verdad). */
  canPost: boolean;
  /** Pista para la app: un miembro común puede responder temas de otros. */
  canReply: boolean;
  children: BoardNode[];
}

export interface CategoryNode {
  id: number;
  name: string;
  boards: BoardNode[];
}

export interface ForumStructure {
  categories: RawCategory[];
  boards: RawBoard[];
  recycleBoardId: number;
  /** Permisos post_new / post_reply_any del grupo 0. */
  postPermissions: RawBoardPermission[];
}

export interface PostingHints {
  canPost: boolean;
  canReply: boolean;
}

export interface VisibleForum {
  tree: { categories: CategoryNode[] };
  /** Ids de secciones públicas. */
  visibleIds: Set<number>;
  boardsById: Map<number, RawBoard>;
  /** Hijos visibles de cada sección visible. */
  childrenOf: Map<number, number[]>;
  /** Pistas de publicación por sección visible. */
  postingById: Map<number, PostingHints>;
}

const GUEST_GROUP = "-1";
const MEMBER_GROUP = "0";
const MAX_DEPTH = 16;

const groupList = (value: string): string[] =>
  String(value ?? "")
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);

/** La sección en sí (sin mirar a sus padres) la puede ver un invitado. */
export const isGuestBoard = (board: RawBoard, recycleBoardId: number): boolean =>
  board.id > 0 &&
  board.id !== recycleBoardId &&
  groupList(board.memberGroups).includes(GUEST_GROUP) &&
  !groupList(board.denyMemberGroups).includes(GUEST_GROUP) &&
  String(board.redirect ?? "").trim() === "";

const NO_POSTING: PostingHints = { canPost: false, canReply: false };

/**
 * Qué puede hacer un miembro común (grupo 0) en cada perfil de permisos: concedido
 * (add_deny = 1) y sin denegación explícita (add_deny = 0).
 */
export const memberPostingByProfile = (rows: RawBoardPermission[]): Map<number, PostingHints> => {
  const granted = new Map<number, Set<string>>();
  const denied = new Map<number, Set<string>>();
  for (const r of rows ?? []) {
    const target = Number(r.addDeny) === 1 ? granted : denied;
    const set = target.get(r.profileId) ?? new Set<string>();
    set.add(String(r.permission));
    target.set(r.profileId, set);
  }
  const out = new Map<number, PostingHints>();
  for (const [profileId, perms] of granted) {
    const deny = denied.get(profileId) ?? new Set<string>();
    const has = (p: string) => perms.has(p) && !deny.has(p);
    out.set(profileId, { canPost: has("post_new"), canReply: has("post_reply_any") });
  }
  return out;
};

/** Pista de publicación de una sección: el perfil lo concede, y la sección admite miembros comunes. */
export const postingHintsFor = (
  board: RawBoard,
  byProfile: Map<number, PostingHints>,
  recycleBoardId: number,
): PostingHints => {
  if (board.id === recycleBoardId || String(board.redirect ?? "").trim() !== "") return NO_POSTING;
  if (!groupList(board.memberGroups).includes(MEMBER_GROUP)) return NO_POSTING;
  if (groupList(board.denyMemberGroups).includes(MEMBER_GROUP)) return NO_POSTING;
  return byProfile.get(board.profileId) ?? NO_POSTING;
};

/**
 * Secciones públicas: la sección y TODOS sus padres tienen que ser visibles para
 * invitados, y su categoría tiene que existir. Más estricto que SMF a propósito.
 */
export const computeVisibleBoardIds = (structure: ForumStructure): Set<number> => {
  const byId = new Map(structure.boards.map((b) => [b.id, b]));
  const categoryIds = new Set(structure.categories.map((c) => c.id));
  const visible = new Set<number>();
  for (const board of structure.boards) {
    let ok = categoryIds.has(board.categoryId);
    let current: RawBoard | undefined = board;
    let depth = 0;
    const seen = new Set<number>();
    while (ok && current) {
      if (seen.has(current.id) || depth > MAX_DEPTH) {
        ok = false;
        break;
      }
      seen.add(current.id);
      if (!isGuestBoard(current, structure.recycleBoardId)) {
        ok = false;
        break;
      }
      if (!current.parentId) break;
      current = byId.get(current.parentId);
      if (!current) ok = false;
      depth += 1;
    }
    if (ok) visible.add(board.id);
  }
  return visible;
};

const byOrder = <T extends { order: number; id: number }>(a: T, b: T) =>
  a.order - b.order || a.id - b.id;

/** Árbol categoría → sección → subsección, en el orden de la web. */
export const buildVisibleForum = (structure: ForumStructure): VisibleForum => {
  const visibleIds = computeVisibleBoardIds(structure);
  const visibleBoards = structure.boards.filter((b) => visibleIds.has(b.id)).sort(byOrder);
  const boardsById = new Map(visibleBoards.map((b) => [b.id, b]));
  const childrenOf = new Map<number, number[]>();
  for (const b of visibleBoards) {
    if (b.parentId && visibleIds.has(b.parentId)) {
      const list = childrenOf.get(b.parentId) ?? [];
      list.push(b.id);
      childrenOf.set(b.parentId, list);
    }
  }

  const byProfile = memberPostingByProfile(structure.postPermissions);
  const postingById = new Map(
    visibleBoards.map((b) => [b.id, postingHintsFor(b, byProfile, structure.recycleBoardId)]),
  );

  const toNode = (b: RawBoard, depth: number): BoardNode => ({
    id: b.id,
    name: plainInline(b.name, 200),
    description: plainInline(b.description, 500),
    topics: Math.max(0, Number(b.numTopics) || 0),
    posts: Math.max(0, Number(b.numPosts) || 0),
    canPost: postingById.get(b.id)?.canPost ?? false,
    canReply: postingById.get(b.id)?.canReply ?? false,
    children:
      depth >= MAX_DEPTH
        ? []
        : (childrenOf.get(b.id) ?? []).map((id) => toNode(boardsById.get(id)!, depth + 1)),
  });

  const categories = [...structure.categories]
    .sort(byOrder)
    .map((c) => ({
      id: c.id,
      name: plainInline(c.name, 200),
      boards: visibleBoards
        .filter((b) => b.categoryId === c.id && !b.parentId)
        .map((b) => toNode(b, 0)),
    }))
    .filter((c) => c.boards.length > 0);

  return { tree: { categories }, visibleIds, boardsById, childrenOf, postingById };
};

/** La sección y todas sus subsecciones visibles. Vacío si la sección no es pública. */
export const boardWithDescendants = (forum: VisibleForum, boardId: number): number[] => {
  if (!forum.visibleIds.has(boardId)) return [];
  const out: number[] = [];
  const stack = [boardId];
  const seen = new Set<number>();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    stack.push(...(forum.childrenOf.get(id) ?? []));
  }
  return out;
};
