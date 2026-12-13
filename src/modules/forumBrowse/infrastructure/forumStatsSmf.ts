import { isForumDbConfigured, queryForumDb } from "../../../helpers/forumSmfDb.js";
import { CodedError, ERROR_CODES } from "../../../helpers/errorCodes.js";
import type { ForumStatsRaw } from "../core/myForumStats.js";

/**
 * Lecturas del foro SMF para las estadísticas propias (solo SELECT, parametrizado).
 * Todas van por índice: smf_members (PK), smf_messages id_member_msg
 * (id_member, approved, id_msg), smf_topics member_started (id_member_started, …) y
 * smf_u0_member_stats (PK). El último mensaje fuerza id_member_msg (índice estándar de
 * SMF 2.1): sin eso MySQL a veces recorre la PK hacia atrás, lento si el último mensaje es viejo.
 */
const str = (v: unknown) => (v == null ? "" : Buffer.isBuffer(v) ? v.toString("utf8") : String(v));

const reputationOf = async (memberId: number): Promise<number | null> => {
  try {
    const rows = await queryForumDb(`SELECT rep FROM {p}u0_member_stats WHERE id_member = ? LIMIT 1`, [memberId]);
    return rows.length ? Number(rows[0].rep) || 0 : null;
  } catch (error) {
    // Tabla del mod de Underc0de: en otro entorno puede no existir. Lo demás sigue.
    const code = String((error as any)?.code ?? "");
    if (code === "ER_NO_SUCH_TABLE" || code === "ER_TABLEACCESS_DENIED_ERROR" || code === "ER_BAD_FIELD_ERROR") {
      return null;
    }
    throw error;
  }
};

export const fetchForumStatsRaw = async (memberId: number): Promise<ForumStatsRaw | null> => {
  if (!isForumDbConfigured()) {
    throw new CodedError(ERROR_CODES.FRM_UNAVAILABLE, "El foro no está disponible en este momento", 503);
  }
  const members = await queryForumDb(
    `SELECT m.last_login,
            (SELECT COUNT(*) FROM {p}messages WHERE id_member = m.id_member AND approved = 1) AS msg_count,
            (SELECT COUNT(*) FROM {p}topics WHERE id_member_started = m.id_member) AS topics_started
       FROM {p}members m
      WHERE m.id_member = ? AND m.is_activated = 1
      LIMIT 1`,
    [memberId],
  );
  if (!members.length) return null;
  const m = members[0];

  const [lastRows, reputation] = await Promise.all([
    queryForumDb(
      `SELECT msg.id_topic, msg.id_board, msg.subject, msg.poster_time, t.approved AS topic_approved
         FROM {p}messages msg FORCE INDEX (id_member_msg)
         JOIN {p}topics t ON t.id_topic = msg.id_topic
        WHERE msg.id_member = ? AND msg.approved = 1
        ORDER BY msg.id_msg DESC
        LIMIT 1`,
      [memberId],
    ),
    reputationOf(memberId),
  ]);
  const lp = lastRows[0];
  return {
    lastLogin: Number(m.last_login) || 0,
    messageCount: Number(m.msg_count) || 0,
    topicsStarted: Number(m.topics_started) || 0,
    reputation,
    lastPost: lp
      ? {
          topicId: Number(lp.id_topic) || 0,
          boardId: Number(lp.id_board) || 0,
          subject: str(lp.subject),
          posterTime: Number(lp.poster_time) || 0,
          topicApproved: Number(lp.topic_approved) === 1,
        }
      : null,
  };
};
