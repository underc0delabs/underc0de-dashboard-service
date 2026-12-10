/**
 * Coordinación con los mails masivos del foro (campaña "volvé", resumen mensual, "Tu impacto"),
 * que salen por el mismo relay y la misma IP. Reglas puras; los datos los trae
 * infrastructure/forumMailCoordination.ts desde la base del foro (solo lectura).
 *
 * Fuentes del foro (MySQL, base app):
 *  smf_u0_digest_log        (edition, id_member, sent_time): cada mail masivo enviado.
 *  smf_u0_mail_bounces      (email): rebotes duros (log del relay + DSN a rebotes@r.underc0de.org).
 *  smf_u0_mail_baddomains   (domain, reason): dominios que el foro no toca (sin MX, descartables,
 *                           typos, historial de rebotes, Microsoft en pausa).
 *  smf_user_alerts_prefs    alert_pref = 'announcements' en 0: baja de anuncios (link u0baja o perfil).
 *  Miembros excluidos a mano de todo envío masivo (U0D_EXCLUIR en u0-Digest.php).
 */

export type ForumRecipientInfo = {
  bounced: boolean;
  badDomainReason: string | null;
  member: {
    /** Todas las cuentas del foro con ese mail (puede haber más de una). */
    idMembers: number[];
    /** COALESCE(pref del miembro, pref global, 1), la más restrictiva: 0 = dado de baja de anuncios. */
    announcements: number;
    /** Último mail masivo del foro (epoch s) o null. */
    lastSentAt: number | null;
  } | null;
};

export const forumExclusionReason = (
  info: ForumRecipientInfo,
  opts: { nowSec: number; minDaysBetween: number; excludedMembers: number[] },
): string | null => {
  if (info.bounced) return "rebote registrado por el foro";
  if (info.badDomainReason) return `dominio excluido por el foro (${info.badDomainReason.replace(/[^a-z0-9-]/gi, "").slice(0, 16)})`;
  const m = info.member;
  if (!m) return null;
  if (m.idMembers.some((id) => opts.excludedMembers.includes(id))) return "excluido de los envíos masivos del foro";
  if (!(m.announcements > 0)) return "dado de baja de anuncios en el foro";
  if (opts.minDaysBetween > 0 && m.lastSentAt != null && m.lastSentAt > opts.nowSec - opts.minDaysBetween * 86400) {
    return "el foro le mandó un mail hace poco";
  }
  return null;
};

/** Familia Microsoft (mismo criterio que u0-volve-filtro.py del foro). */
const MICROSOFT = /^(hotmail|outlook|live|msn|windowslive|passport)\.[a-z.]+$/;

export const isMicrosoftDomain = (email: string): boolean => MICROSOFT.test((email.split("@")[1] ?? "").toLowerCase());

export type ForumVolume = { sentLast24h: number; lastSentAt: number | null };

/**
 * Cupo de este minuto: el ritmo propio, menos lo que ya salió en 24 h entre la app y el foro
 * (MAIL_DAILY_LIMIT es el tope de la IP, no solo de la app). Mientras el foro esté mandando
 * una tanda (algo enviado hace menos de quietMinutes) la app no manda, para no sumar ráfagas.
 */
export const roomThisTick = (opts: {
  ratePerMinute: number;
  dailyLimit: number;
  appSentLast24h: number;
  forum: ForumVolume | null;
  nowSec: number;
  quietMinutes: number;
}): number => {
  const forumSent = opts.forum?.sentLast24h ?? 0;
  if (opts.forum?.lastSentAt != null && opts.forum.lastSentAt > opts.nowSec - opts.quietMinutes * 60) return 0;
  return Math.max(0, Math.min(opts.ratePerMinute, opts.dailyLimit - opts.appSentLast24h - forumSent));
};
