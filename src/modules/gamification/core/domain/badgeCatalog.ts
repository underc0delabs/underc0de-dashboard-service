/**
 * Catálogo de insignias. Vive en código (no en la base): agregar una insignia es
 * sumar una entrada acá con un `metric` que el evaluador sepa calcular. Los ids
 * se guardan en UserBadges.badgeId, así que NO se renombran una vez publicados.
 *
 * `icon` es un emoji para que la app lo pueda dibujar sin assets nuevos.
 * Nombre y descripción van en español como respaldo; la app los traduce por id.
 */
export type BadgeMetric =
  | "profileComplete"
  | "raffleEntries"
  | "rafflesWon"
  | "eventsAttended"
  | "connections"
  | "isPro"
  | "accountAgeDays"
  | "forumPosts";

export type BadgeCategory = "profile" | "raffles" | "events" | "community" | "forum";

export interface BadgeDefinition {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: BadgeCategory;
  criterion: {
    metric: BadgeMetric;
    /** Valor mínimo de la métrica para obtenerla (inclusive). */
    threshold: number;
  };
}

export const BADGE_CATALOG: readonly BadgeDefinition[] = [
  {
    id: "profile_complete",
    name: "Perfil completo",
    description: "Completaste nombre, apellido, teléfono, nacimiento, país y provincia.",
    icon: "📝",
    category: "profile",
    criterion: { metric: "profileComplete", threshold: 1 },
  },
  {
    id: "first_raffle",
    name: "Primer sorteo",
    description: "Participaste en tu primer sorteo.",
    icon: "🎟️",
    category: "raffles",
    criterion: { metric: "raffleEntries", threshold: 1 },
  },
  {
    id: "ten_raffles",
    name: "Habitué de sorteos",
    description: "Participaste en 10 sorteos.",
    icon: "🎰",
    category: "raffles",
    criterion: { metric: "raffleEntries", threshold: 10 },
  },
  {
    id: "raffle_winner",
    name: "Ganador",
    description: "Ganaste un sorteo.",
    icon: "🏆",
    category: "raffles",
    criterion: { metric: "rafflesWon", threshold: 1 },
  },
  {
    id: "event_attendee",
    name: "Presente",
    description: "Hiciste check-in en un evento presencial.",
    icon: "📍",
    category: "events",
    criterion: { metric: "eventsAttended", threshold: 1 },
  },
  {
    id: "first_connection",
    name: "Primera conexión",
    description: "Sumaste tu primer amigo en la comunidad.",
    icon: "🤝",
    category: "community",
    criterion: { metric: "connections", threshold: 1 },
  },
  {
    id: "pro_member",
    name: "Miembro PRO",
    description: "Apoyás a Underc0de con una suscripción PRO.",
    icon: "⭐",
    category: "community",
    criterion: { metric: "isPro", threshold: 1 },
  },
  {
    id: "anniversary_1y",
    name: "Aniversario",
    description: "Cumpliste 1 año con cuenta en la app.",
    icon: "🎂",
    category: "community",
    criterion: { metric: "accountAgeDays", threshold: 365 },
  },
  {
    id: "forum_first_post",
    name: "Primer post",
    description: "Publicaste tu primer mensaje en el foro.",
    icon: "✍️",
    category: "forum",
    criterion: { metric: "forumPosts", threshold: 1 },
  },
  {
    id: "forum_10_replies",
    name: "Conversador",
    description: "Llegaste a 10 mensajes en el foro.",
    icon: "💬",
    category: "forum",
    criterion: { metric: "forumPosts", threshold: 10 },
  },
  {
    id: "forum_100_posts",
    name: "Veterano del foro",
    description: "Llegaste a 100 mensajes en el foro.",
    icon: "🛡️",
    category: "forum",
    criterion: { metric: "forumPosts", threshold: 100 },
  },
  {
    id: "forum_1000_posts",
    name: "Leyenda del foro",
    description: "Llegaste a 1.000 mensajes en el foro.",
    icon: "👑",
    category: "forum",
    criterion: { metric: "forumPosts", threshold: 1000 },
  },
] as const;

export const BADGE_IDS = new Set(BADGE_CATALOG.map((badge) => badge.id));

export const findBadge = (id: string): BadgeDefinition | undefined =>
  BADGE_CATALOG.find((badge) => badge.id === id);
