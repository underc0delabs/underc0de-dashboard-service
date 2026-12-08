import {
  BADGE_CATALOG,
  BadgeDefinition,
  BadgeMetric,
} from "./badgeCatalog.js";

/**
 * Métricas de un usuario. `forumPosts` es null cuando no se pudo consultar el
 * foro (sin token del foro o la API no respondió): en ese caso las insignias del
 * foro no se otorgan ni se dan por perdidas, quedan "sin datos".
 */
export type BadgeMetrics = Record<Exclude<BadgeMetric, "forumPosts">, number> & {
  forumPosts: number | null;
};

export interface ProfileFields {
  name?: string | null;
  lastname?: string | null;
  phone?: string | null;
  birthday?: Date | string | null;
  country?: string | null;
  province?: string | null;
}

const hasText = (value: unknown): boolean =>
  typeof value === "string" && value.trim().length > 0;

const hasValidDate = (value: unknown): boolean => {
  if (value == null || value === "") return false;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms);
};

/** Mismo criterio que la app (isProfileIncomplete): los seis datos personales cargados. */
export const isProfileComplete = (user: ProfileFields): boolean =>
  hasText(user.name) &&
  hasText(user.lastname) &&
  hasText(user.phone) &&
  hasValidDate(user.birthday) &&
  hasText(user.country) &&
  hasText(user.province);

/** Días completos desde la creación de la cuenta. */
export const accountAgeDays = (
  createdAt: Date | string | null | undefined,
  now: Date = new Date(),
): number => {
  if (!createdAt) return 0;
  const ms = createdAt instanceof Date ? createdAt.getTime() : Date.parse(String(createdAt));
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.floor((now.getTime() - ms) / (24 * 60 * 60 * 1000)));
};

export interface BadgeProgress {
  badge: BadgeDefinition;
  earned: boolean;
  /** Valor actual (acotado al umbral); null si no hay datos (foro). */
  current: number | null;
  target: number;
}

export const evaluateBadges = (
  metrics: BadgeMetrics,
  catalog: readonly BadgeDefinition[] = BADGE_CATALOG,
): BadgeProgress[] =>
  catalog.map((badge) => {
    const raw = metrics[badge.criterion.metric];
    const target = badge.criterion.threshold;
    if (raw == null || !Number.isFinite(raw)) {
      return { badge, earned: false, current: null, target };
    }
    return {
      badge,
      earned: raw >= target,
      current: Math.min(Math.max(0, raw), target),
      target,
    };
  });

/** Insignias ganadas que todavía no están guardadas (lo que hay que insertar). */
export const pendingAwards = (
  progress: BadgeProgress[],
  alreadyAwarded: Iterable<string>,
): string[] => {
  const owned = new Set(alreadyAwarded);
  return progress
    .filter((item) => item.earned && !owned.has(item.badge.id))
    .map((item) => item.badge.id);
};
