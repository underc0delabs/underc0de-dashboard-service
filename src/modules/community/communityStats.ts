/**
 * Números de la comunidad para el modal del logo en la app (datos públicos: son los
 * mismos que muestra el pie del foro). Lógica pura + caché en memoria.
 */

export interface ForumCommunityRaw {
  /** Unix (segundos) del primer registro del foro. */
  firstRegisteredAt: number;
  totalMembers: number;
  totalMessages: number;
  totalTopics: number;
  onlineMembers: number;
  onlineGuests: number;
}

export interface CommunityStats {
  foundedAt: string;
  years: number;
  members: number;
  posts: number;
  topics: number;
  online: { total: number; members: number; guests: number };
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

export const buildCommunityStats = (raw: ForumCommunityRaw, now: Date): CommunityStats => {
  const founded = new Date(nonNegativeInt(raw.firstRegisteredAt) * 1000);
  const members = nonNegativeInt(raw.onlineMembers);
  const guests = nonNegativeInt(raw.onlineGuests);
  return {
    foundedAt: founded.toISOString().slice(0, 10),
    years: raw.firstRegisteredAt > 0 ? fullYearsBetween(founded, now) : 0,
    members: nonNegativeInt(raw.totalMembers),
    posts: nonNegativeInt(raw.totalMessages),
    topics: nonNegativeInt(raw.totalTopics),
    // Sin bots de buscadores: solo personas (usuarios logueados + visitantes).
    online: { total: members + guests, members, guests },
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
