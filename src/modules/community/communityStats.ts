/**
 * Números de la comunidad para el modal del logo en la app (datos públicos: son los
 * mismos que muestra el pie del foro). Lógica pura + caché en memoria.
 */

/**
 * Fecha de fundación de Underc0de (dato del dueño). No se toma del foro: el registro más
 * antiguo de smf_members (2010-02-03) es anterior a la fundación real.
 */
export const COMMUNITY_FOUNDED_AT = "2011-01-05";

export interface ForumCommunityRaw {
  totalMembers: number;
  totalMessages: number;
  totalTopics: number;
  onlineMembers: number;
  onlineGuests: number;
  /** Todas las filas de smf_log_online en la ventana del foro (ver fetchCommunityRaw). */
  forumOnline?: {
    total: number;
    members: number;
    guests: number;
    spiders: number;
    app: number;
    windowMinutes: number;
  };
}

/**
 * Conectados como los muestra el foro (TODO: usuarios, invitados, app, buscadores y
 * bots). `app` es parte de `members`. Campo nuevo: `online` queda igual para la app vieja.
 */
export interface ForumOnline {
  total: number;
  members: number;
  guests: number;
  spiders: number;
  app: number;
  windowMinutes: number;
}

export interface CommunityStats {
  foundedAt: string;
  years: number;
  members: number;
  posts: number;
  topics: number;
  online: { total: number; members: number; guests: number };
  /** null si el foro no lo informó. */
  onlineForum: ForumOnline | null;
  generatedAt: string;
}

const nonNegativeInt = (v: unknown): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Años cumplidos entre la fecha de inicio y `now` (cuenta el aniversario exacto). */
export const fullYearsBetween = (from: Date, now: Date): number => {
  let years = now.getUTCFullYear() - from.getUTCFullYear();
  const beforeAnniversary =
    now.getUTCMonth() < from.getUTCMonth() ||
    (now.getUTCMonth() === from.getUTCMonth() && now.getUTCDate() < from.getUTCDate());
  if (beforeAnniversary) years -= 1;
  return Math.max(0, years);
};

export const buildForumOnline = (raw: ForumCommunityRaw["forumOnline"]): ForumOnline | null => {
  if (!raw || typeof raw !== "object") return null;
  const members = nonNegativeInt(raw.members);
  const guests = nonNegativeInt(raw.guests);
  const spiders = nonNegativeInt(raw.spiders);
  // El total es el COUNT(*) del foro; nunca menos que la suma del desglose.
  const total = Math.max(nonNegativeInt(raw.total), members + guests + spiders);
  return {
    total,
    members,
    guests,
    spiders,
    app: Math.min(nonNegativeInt(raw.app), members),
    windowMinutes: nonNegativeInt(raw.windowMinutes),
  };
};

export const buildCommunityStats = (raw: ForumCommunityRaw, now: Date): CommunityStats => {
  const founded = new Date(`${COMMUNITY_FOUNDED_AT}T00:00:00Z`);
  const members = nonNegativeInt(raw.onlineMembers);
  const guests = nonNegativeInt(raw.onlineGuests);
  return {
    foundedAt: COMMUNITY_FOUNDED_AT,
    years: fullYearsBetween(founded, now),
    members: nonNegativeInt(raw.totalMembers),
    posts: nonNegativeInt(raw.totalMessages),
    topics: nonNegativeInt(raw.totalTopics),
    // Sin bots de buscadores: solo personas (usuarios logueados + visitantes).
    online: { total: members + guests, members, guests },
    onlineForum: buildForumOnline(raw.forumOnline),
    generatedAt: now.toISOString(),
  };
};

/**
 * Caché con una sola consulta en vuelo: muchos pedidos a la vez (o un abuso) no
 * multiplican las consultas al foro. Si el foro falla, se sigue sirviendo el último
 * dato bueno mientras no tenga más de `staleMs`.
 */
export const createCommunityStatsCache = (
  load: () => Promise<ForumCommunityRaw>,
  opts: { ttlMs: number; staleMs: number; now?: () => Date },
) => {
  const clock = opts.now ?? (() => new Date());
  let cached: { at: number; data: CommunityStats } | null = null;
  let inFlight: Promise<CommunityStats> | null = null;

  return async (): Promise<CommunityStats> => {
    const now = clock();
    if (cached && now.getTime() - cached.at < opts.ttlMs) return cached.data;
    if (!inFlight) {
      inFlight = load()
        .then((raw) => {
          const data = buildCommunityStats(raw, clock());
          cached = { at: clock().getTime(), data };
          return data;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    try {
      return await inFlight;
    } catch (error) {
      if (cached && now.getTime() - cached.at < opts.staleMs) return cached.data;
      throw error;
    }
  };
};
