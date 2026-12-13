/**
 * Miembros del foro conectados ahora, para el modal "Underc0de en números" de la app.
 *
 * Privacidad (lo van a probar):
 * - Solo miembros logueados (sin invitados ni bots) que NO ocultan su estado
 *   (show_online = 1; SMF los esconde a quien no es admin) y con la cuenta activada.
 * - Solo id del foro, nombre público, avatar https, si está en la app y la cuenta de la
 *   app vinculada (SOLO por ForumAccountLinks). Nunca email, IP, sesión ni qué está viendo.
 * La lista es la misma para todos los que preguntan: se cachea una sola vez.
 */
import { safeAvatarUrl } from "../forumBrowse/core/forumBrowseService.js";

export const ONLINE_MEMBERS_LIMIT = 200;
const MAX_NAME_LENGTH = 80;

/** Fila del foro (ya agregada por miembro). */
export interface OnlineMemberRow {
  memberId: number;
  realName: string | null;
  memberName: string | null;
  avatar: string | null;
  lastSeen: number;
  inApp: boolean;
}

export interface OnlineMember {
  forumMemberId: number;
  name: string;
  avatarUrl: string | null;
  inApp: boolean;
  appUserId?: number;
}

export interface OnlineMembersResult {
  members: OnlineMember[];
  /** Miembros visibles conectados (puede ser más que `members.length`). */
  total: number;
  truncated: boolean;
  windowMinutes: number;
  generatedAt: string;
}

const isPositiveId = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

/** Nombre como lo muestra el foro: real_name y, si está vacío, member_name. Sin controles. */
export const publicMemberName = (realName: unknown, memberName: unknown): string | null => {
  for (const raw of [realName, memberName]) {
    if (typeof raw !== "string") continue;
    // eslint-disable-next-line no-control-regex
    const clean = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
    if (clean) return clean.slice(0, MAX_NAME_LENGTH);
  }
  return null;
};

/**
 * Arma la lista: descarta filas inválidas y duplicadas, primero los que están en la app y
 * después los de actividad más reciente; corta en `limit`.
 */
export const buildOnlineMembers = (
  rows: OnlineMemberRow[],
  appUserByMember: Map<number, number>,
  opts: { windowMinutes: number; now: Date; limit?: number },
): OnlineMembersResult => {
  const limit = opts.limit ?? ONLINE_MEMBERS_LIMIT;
  const byId = new Map<number, OnlineMember & { lastSeen: number }>();
  for (const row of rows) {
    if (!isPositiveId(row.memberId)) continue;
    const name = publicMemberName(row.realName, row.memberName);
    if (!name) continue;
    const lastSeen = Number.isFinite(row.lastSeen) ? row.lastSeen : 0;
    const prev = byId.get(row.memberId);
    if (prev) {
      prev.inApp = prev.inApp || row.inApp === true;
      prev.lastSeen = Math.max(prev.lastSeen, lastSeen);
      continue;
    }
    const appUserId = appUserByMember.get(row.memberId);
    byId.set(row.memberId, {
      forumMemberId: row.memberId,
      name,
      avatarUrl: safeAvatarUrl(row.avatar),
      inApp: row.inApp === true,
      ...(isPositiveId(appUserId) ? { appUserId } : {}),
      lastSeen,
    });
  }
  const sorted = [...byId.values()].sort(
    (a, b) =>
      Number(b.inApp) - Number(a.inApp) ||
      b.lastSeen - a.lastSeen ||
      a.name.localeCompare(b.name, "es", { sensitivity: "base" }) ||
      a.forumMemberId - b.forumMemberId,
  );
  const members = sorted.slice(0, limit).map(({ lastSeen: _lastSeen, ...m }) => m);
  return {
    members,
    total: sorted.length,
    truncated: sorted.length > members.length,
    windowMinutes: opts.windowMinutes,
    generatedAt: opts.now.toISOString(),
  };
};

/** Caché con una sola consulta en vuelo y dato viejo de respaldo si el foro falla. */
export const createOnlineMembersCache = (
  load: () => Promise<OnlineMembersResult>,
  opts: { ttlMs: number; staleMs: number; now?: () => number },
) => {
  const clock = opts.now ?? Date.now;
  let cached: { at: number; data: OnlineMembersResult } | null = null;
  let inFlight: Promise<OnlineMembersResult> | null = null;
  return async (): Promise<OnlineMembersResult> => {
    const now = clock();
    if (cached && now - cached.at < opts.ttlMs) return cached.data;
    if (!inFlight) {
      inFlight = load()
        .then((data) => {
          cached = { at: clock(), data };
          return data;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    try {
      return await inFlight;
    } catch (error) {
      if (cached && now - cached.at < opts.staleMs) return cached.data;
      throw error;
    }
  };
};
