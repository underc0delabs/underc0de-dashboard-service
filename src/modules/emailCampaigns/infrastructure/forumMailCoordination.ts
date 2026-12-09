import { queryForumDb } from "../../../helpers/forumSmfDb.js";
import { ForumRecipientInfo, ForumVolume } from "../core/forumCoordination.js";

/**
 * Lecturas de la base del foro para coordinar los mails de la app con los masivos del foro.
 * Solo SELECT, con el usuario de solo lectura (FORUM_DB_*, por el túnel). Si algo falla,
 * lanza: la cola no manda ese minuto (falla cerrada).
 */

let volumeCache: { at: number; value: ForumVolume } | null = null;
const VOLUME_TTL_MS = 2 * 60_000;

export const forumMailCoordination = {
  /** Mails masivos del foro en 24 h y el último (para el cupo compartido). Cache de 2 min. */
  async volume(): Promise<ForumVolume> {
    if (volumeCache && Date.now() - volumeCache.at < VOLUME_TTL_MS) return volumeCache.value;
    const [row] = await queryForumDb(
      `SELECT SUM(sent_time > UNIX_TIMESTAMP() - 86400) AS sent24, MAX(sent_time) AS last_sent FROM {p}u0_digest_log`,
    );
    const value: ForumVolume = {
      sentLast24h: Number(row?.sent24 ?? 0) || 0,
      lastSentAt: row?.last_sent != null ? Number(row.last_sent) : null,
    };
    volumeCache = { at: Date.now(), value };
    return value;
  },

  /**
   * Freno puesto por el vigilante del foro (tabla opcional {p}u0_mail_freno, ver
   * documentacion/operaciones.md). Si la tabla no existe todavía, no hay freno.
   */
  async brake(): Promise<string | null> {
    try {
      const [row] = await queryForumDb(
        `SELECT reason FROM {p}u0_mail_freno WHERE until_time > UNIX_TIMESTAMP() ORDER BY until_time DESC LIMIT 1`,
      );
      return row ? String(row.reason ?? "freno del foro").replace(/[^\w .,:%()-]/g, "").slice(0, 80) || "freno del foro" : null;
    } catch (error: any) {
      if (error?.code === "ER_NO_SUCH_TABLE") return null;
      throw error;
    }
  },

  /** Lo que el foro sabe de cada dirección (rebotes, dominios malos, baja de anuncios, último masivo). */
  async recipients(emails: string[]): Promise<Map<string, ForumRecipientInfo>> {
    const list = [...new Set(emails.map((e) => e.toLowerCase()))];
    const result = new Map<string, ForumRecipientInfo>();
    for (const e of list) result.set(e, { bounced: false, badDomainReason: null, member: null });
    if (!list.length) return result;
    const domains = [...new Set(list.map((e) => e.split("@")[1]))];

    // Las tablas del foro usan collation *_ci: la comparación ya ignora mayúsculas.
    const bounces = await queryForumDb(`SELECT email FROM {p}u0_mail_bounces WHERE email IN (?)`, [list]);
    for (const r of bounces) {
      const info = result.get(String(r.email).trim().toLowerCase());
      if (info) info.bounced = true;
    }

    const bad = await queryForumDb(`SELECT domain, reason FROM {p}u0_mail_baddomains WHERE domain IN (?)`, [domains]);
    const badMap = new Map(bad.map((r) => [String(r.domain).toLowerCase(), String(r.reason || "excluido")]));
    for (const [email, info] of result) info.badDomainReason = badMap.get(email.split("@")[1]) ?? null;

    const members = await queryForumDb(
      `SELECT m.id_member, LOWER(TRIM(m.email_address)) AS email,
              COALESCE(p.alert_value, d.alert_value, 1) AS announcements
         FROM {p}members m
         LEFT JOIN {p}user_alerts_prefs p ON p.id_member = m.id_member AND p.alert_pref = 'announcements'
         LEFT JOIN {p}user_alerts_prefs d ON d.id_member = 0 AND d.alert_pref = 'announcements'
        WHERE m.email_address IN (?)`,
      [list],
    );
    const byId = new Map<number, string>();
    for (const r of members) {
      const email = String(r.email);
      const info = result.get(email);
      if (!info) continue;
      const announcements = Number(r.announcements);
      // Si hay varias cuentas con el mismo mail, manda la más restrictiva.
      if (!info.member) info.member = { idMembers: [], announcements, lastSentAt: null };
      info.member.idMembers.push(Number(r.id_member));
      info.member.announcements = Math.min(info.member.announcements, announcements);
      byId.set(Number(r.id_member), email);
    }

    if (byId.size) {
      const sent = await queryForumDb(
        `SELECT id_member, MAX(sent_time) AS last_sent FROM {p}u0_digest_log WHERE id_member IN (?) GROUP BY id_member`,
        [[...byId.keys()]],
      );
      for (const r of sent) {
        const info = result.get(byId.get(Number(r.id_member)) ?? "");
        const last = Number(r.last_sent);
        if (info?.member && Number.isFinite(last) && (info.member.lastSentAt == null || last > info.member.lastSentAt)) {
          info.member.lastSentAt = last;
        }
      }
    }
    return result;
  },
};
