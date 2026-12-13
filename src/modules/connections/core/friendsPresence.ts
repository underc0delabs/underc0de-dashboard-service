/**
 * "¿Quién de mis amigos está conectado?" para la pantalla Mis amigos de la app.
 * GET /connections/friends/online (con sesión).
 *
 * Privacidad (lo van a probar):
 * - Solo los amigos ACEPTADOS de quien llama (el id sale del JWT, nunca de un parámetro).
 * - El miembro del foro se identifica SOLO por ForumAccountLinks (nunca por email ni nombre).
 * - Fuente: smf_log_online con la misma ventana que el foro ("conectados ahora").
 * - Quien oculta su estado en el foro (show_online = 0) sale siempre desconectado y sin
 *   "última actividad", igual que lo ve cualquier no admin en el foro.
 * - Nunca se devuelven IP, sesión, URL ni qué está mirando; solo un booleano, si es desde la
 *   app y una fecha de última actividad (la misma que muestra el perfil del foro).
 */

export interface MemberPresenceRow {
  memberId: number;
  /** show_online del foro: false = el miembro oculta su estado. */
  showOnline: boolean;
  /** MAX(log_time) dentro de la ventana (segundos), 0 si no está conectado. */
  lastSeen: number;
  inApp: boolean;
  /** last_login (segundos), 0 si nunca. */
  lastLogin: number;
}

export interface FriendPresence {
  userId: number;
  forumMemberId: number | null;
  online: boolean;
  inApp: boolean;
  lastActiveAt: string | null;
}

export interface FriendsPresenceResult {
  friends: FriendPresence[];
  /** false si el foro no respondió: todos salen desconectados. */
  available: boolean;
  windowMinutes: number;
  generatedAt: string;
}

export interface FriendsPresenceDeps {
  /** Ids de los amigos aceptados (y activos) del usuario. */
  listFriendIds(actorId: number): Promise<number[]>;
  /** appUserId → forumMemberId, SOLO por ForumAccountLinks. */
  forumMembersOf(appUserIds: number[]): Promise<Map<number, number>>;
  /** Una consulta al foro para todos los miembros pedidos. */
  fetchPresence(memberIds: number[]): Promise<{ windowMinutes: number; rows: MemberPresenceRow[] }>;
}

const isPositiveId = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

const toIso = (seconds: number, nowMs: number): string | null => {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  // Relojes desfasados: nunca una fecha en el futuro.
  return new Date(Math.min(seconds * 1000, nowMs)).toISOString();
};

/** Arma la respuesta. Pura: sin red ni base. */
export const buildFriendsPresence = (
  friendIds: number[],
  links: Map<number, number>,
  presence: { windowMinutes: number; rows: MemberPresenceRow[] } | null,
  now: Date,
): FriendsPresenceResult => {
  const byMember = new Map<number, MemberPresenceRow>();
  for (const row of presence?.rows ?? []) {
    if (isPositiveId(row.memberId) && !byMember.has(row.memberId)) byMember.set(row.memberId, row);
  }
  const nowMs = now.getTime();
  const seen = new Set<number>();
  const friends: FriendPresence[] = [];
  for (const userId of friendIds) {
    if (!isPositiveId(userId) || seen.has(userId)) continue;
    seen.add(userId);
    const memberId = links.get(userId);
    const forumMemberId = isPositiveId(memberId) ? memberId : null;
    const row = forumMemberId != null ? byMember.get(forumMemberId) : undefined;
    if (!row || row.showOnline !== true) {
      // Sin cuenta del foro vinculada, sin datos o con el estado oculto: desconectado.
      friends.push({ userId, forumMemberId, online: false, inApp: false, lastActiveAt: null });
      continue;
    }
    const lastSeen = Number.isFinite(row.lastSeen) && row.lastSeen > 0 ? row.lastSeen : 0;
    const lastLogin = Number.isFinite(row.lastLogin) && row.lastLogin > 0 ? row.lastLogin : 0;
    const online = lastSeen > 0;
    friends.push({
      userId,
      forumMemberId,
      online,
      inApp: online && row.inApp === true,
      lastActiveAt: toIso(Math.max(lastSeen, lastLogin), nowMs),
    });
  }
  return {
    friends,
    available: presence != null,
    windowMinutes: presence?.windowMinutes ?? 0,
    generatedAt: now.toISOString(),
  };
};

/**
 * Servicio con caché corta por usuario (una consulta al foro por usuario cada `ttlMs` como
 * mucho, y una sola en vuelo). Si el foro falla, la lista sale igual (todos desconectados,
 * available = false) para que la pantalla no se rompa.
 */
export const createFriendsPresenceService = (
  deps: FriendsPresenceDeps,
  opts: { ttlMs: number; maxEntries?: number; now?: () => number } = { ttlMs: 30_000 },
) => {
  const clock = opts.now ?? Date.now;
  const maxEntries = opts.maxEntries ?? 2000;
  const cache = new Map<number, { at: number; data: FriendsPresenceResult }>();
  const inFlight = new Map<number, Promise<FriendsPresenceResult>>();

  const load = async (actorId: number): Promise<FriendsPresenceResult> => {
    const friendIds = (await deps.listFriendIds(actorId)).filter(isPositiveId);
    if (!friendIds.length) return buildFriendsPresence([], new Map(), { windowMinutes: 0, rows: [] }, new Date(clock()));
    const links = await deps.forumMembersOf(friendIds);
    const memberIds = [...new Set(friendIds.map((id) => links.get(id)).filter(isPositiveId))];
    let presence: { windowMinutes: number; rows: MemberPresenceRow[] } | null = { windowMinutes: 0, rows: [] };
    if (memberIds.length) {
      try {
        presence = await deps.fetchPresence(memberIds);
      } catch (error) {
        console.warn("[friends-online] foro no disponible:", error instanceof Error ? error.message : error);
        presence = null;
      }
    }
    return buildFriendsPresence(friendIds, links, presence, new Date(clock()));
  };

  return {
    async get(actorId: number): Promise<FriendsPresenceResult> {
      if (!isPositiveId(actorId)) throw new Error("usuario inválido");
      const hit = cache.get(actorId);
      if (hit && clock() - hit.at < opts.ttlMs) return hit.data;
      let pending = inFlight.get(actorId);
      if (!pending) {
        pending = load(actorId)
          .then((data) => {
            // Lo que no respondió el foro no se guarda: el próximo pedido vuelve a probar.
            if (data.available) {
              cache.delete(actorId);
              cache.set(actorId, { at: clock(), data });
              while (cache.size > maxEntries) {
                const oldest = cache.keys().next().value;
                if (oldest === undefined) break;
                cache.delete(oldest);
              }
            }
            return data;
          })
          .finally(() => inFlight.delete(actorId));
        inFlight.set(actorId, pending);
      }
      return pending;
    },
  };
};
