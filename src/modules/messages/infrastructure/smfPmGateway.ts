import { isForumDbConfigured, queryForumDb } from "../../../helpers/forumSmfDb.js";
import type { PmIndexRow } from "../core/domain/messagesDomain.js";

/**
 * Lecturas de PMs en la base del foro (SMF 2.x, SOLO lectura). Todas las consultas
 * filtran por el id_member de quien pide (resuelto por el servidor desde el JWT +
 * ForumAccountLinks): un PM solo sale si esa persona es el remitente (y no lo borró)
 * o un destinatario que no lo borró. Todo parametrizado; `{p}` es el prefijo de
 * tablas de la configuración del servidor.
 *
 * Esquema SMF: personal_messages(id_pm, id_member_from, deleted_by_sender, msgtime,
 * subject, body) y pm_recipients(id_pm, id_member, is_read [bit 1 = leído], deleted).
 */

export interface PmRow {
  pmId: number;
  fromMemberId: number;
  msgtime: number;
  subject: string;
  body: string;
}

export interface ForumMemberCard {
  memberId: number;
  memberName: string;
  realName: string;
  avatar: string | null;
}

export interface IPmGateway {
  isAvailable(): boolean;
  /** Índice liviano de PMs del miembro (enviados y recibidos, no borrados), más nuevos primero. */
  listIndex(memberId: number, limitPerSide: number): Promise<PmIndexRow[]>;
  /** PMs por id, SOLO si el miembro es remitente (no borrado) o destinatario (no borrado). */
  fetchVisiblePms(memberId: number, pmIds: number[]): Promise<PmRow[]>;
  /** Página de la conversación entre dos miembros, del más nuevo al más viejo (limit filas). */
  fetchThread(memberId: number, otherId: number, beforePmId: number | null, limit: number): Promise<PmRow[]>;
  /** ¿Hay PMs de otherId a memberId sin leer? (para no llamar a api-foro de más). */
  hasUnreadFrom(memberId: number, otherId: number): Promise<boolean>;
  countUnread(memberId: number): Promise<number>;
  /** Asunto del último PM entre los dos (visible para memberId) o null. */
  lastSubjectBetween(memberId: number, otherId: number): Promise<string | null>;
  members(ids: number[]): Promise<Map<number, ForumMemberCard>>;
  /** PMs nuevos (id_pm > afterId) con sus destinatarios no borrados, para el cron de push. */
  listNewPms(afterId: number, limit: number): Promise<Array<PmRow & { recipientIds: number[] }>>;
  maxPmId(): Promise<number>;
}

const ids = (list: number[]) =>
  [...new Set(list.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];

const str = (v: unknown) => (v == null ? "" : String(v));

const toPm = (r: any): PmRow => ({
  pmId: Number(r.id_pm),
  fromMemberId: Number(r.id_member_from) || 0,
  msgtime: Number(r.msgtime) || 0,
  subject: str(r.subject),
  body: str(r.body),
});

export const SmfPmGateway = (): IPmGateway => {
  const gateway: IPmGateway = {
    isAvailable: () => isForumDbConfigured(),

    async listIndex(memberId, limitPerSide) {
      const limit = Math.max(1, Math.min(10_000, Math.floor(limitPerSide)));
      const [received, sent] = await Promise.all([
        queryForumDb(
          `SELECT pr.id_pm, pm.id_member_from AS other_id, (pr.is_read & 1) AS is_read
             FROM {p}pm_recipients pr
             JOIN {p}personal_messages pm ON pm.id_pm = pr.id_pm
            WHERE pr.id_member = ? AND pr.deleted = 0 AND pm.id_member_from > 0
            ORDER BY pr.id_pm DESC
            LIMIT ${limit}`,
          [memberId],
        ),
        queryForumDb(
          `SELECT pm.id_pm, pr.id_member AS other_id
             FROM {p}personal_messages pm
             JOIN {p}pm_recipients pr ON pr.id_pm = pm.id_pm
            WHERE pm.id_member_from = ? AND pm.deleted_by_sender = 0
            ORDER BY pm.id_pm DESC
            LIMIT ${limit}`,
          [memberId],
        ),
      ]);
      return [
        ...received.map((r) => ({
          pmId: Number(r.id_pm),
          otherMemberId: Number(r.other_id),
          fromMe: false,
          unread: Number(r.is_read) === 0,
        })),
        ...sent.map((r) => ({
          pmId: Number(r.id_pm),
          otherMemberId: Number(r.other_id),
          fromMe: true,
          unread: false,
        })),
      ];
    },

    async fetchVisiblePms(memberId, pmIds) {
      const list = ids(pmIds).slice(0, 200);
      if (!list.length) return [];
      const rows = await queryForumDb(
        `SELECT pm.id_pm, pm.id_member_from, pm.msgtime, pm.subject, LEFT(pm.body, 20000) AS body
           FROM {p}personal_messages pm
          WHERE pm.id_pm IN (${list.map(() => "?").join(", ")})
            AND ((pm.id_member_from = ? AND pm.deleted_by_sender = 0)
                 OR EXISTS (SELECT 1 FROM {p}pm_recipients r
                             WHERE r.id_pm = pm.id_pm AND r.id_member = ? AND r.deleted = 0))`,
        [...list, memberId, memberId],
      );
      return rows.map(toPm);
    },

    async fetchThread(memberId, otherId, beforePmId, limit) {
      const max = Math.max(1, Math.min(100, Math.floor(limit)));
      const before = beforePmId && beforePmId > 0 ? beforePmId : 2147483647;
      const rows = await queryForumDb(
        `SELECT pm.id_pm, pm.id_member_from, pm.msgtime, pm.subject, LEFT(pm.body, 65535) AS body
           FROM {p}personal_messages pm
          WHERE pm.id_pm < ?
            AND ((pm.id_member_from = ? AND pm.deleted_by_sender = 0
                  AND EXISTS (SELECT 1 FROM {p}pm_recipients r WHERE r.id_pm = pm.id_pm AND r.id_member = ?))
              OR (pm.id_member_from = ?
                  AND EXISTS (SELECT 1 FROM {p}pm_recipients r
                               WHERE r.id_pm = pm.id_pm AND r.id_member = ? AND r.deleted = 0)))
          ORDER BY pm.id_pm DESC
          LIMIT ${max}`,
        [before, memberId, otherId, otherId, memberId],
      );
      return rows.map(toPm);
    },

    async hasUnreadFrom(memberId, otherId) {
      const rows = await queryForumDb(
        `SELECT 1 AS x
           FROM {p}pm_recipients pr
           JOIN {p}personal_messages pm ON pm.id_pm = pr.id_pm
          WHERE pr.id_member = ? AND pm.id_member_from = ? AND pr.deleted = 0 AND (pr.is_read & 1) = 0
          LIMIT 1`,
        [memberId, otherId],
      );
      return rows.length > 0;
    },

    async countUnread(memberId) {
      const rows = await queryForumDb(
        `SELECT COUNT(*) AS n FROM {p}pm_recipients
          WHERE id_member = ? AND deleted = 0 AND (is_read & 1) = 0`,
        [memberId],
      );
      return Math.max(0, Number(rows[0]?.n) || 0);
    },

    async lastSubjectBetween(memberId, otherId) {
      const [last] = await gateway.fetchThread(memberId, otherId, null, 1);
      return last ? last.subject : null;
    },

    async members(memberIds) {
      const list = ids(memberIds).slice(0, 500);
      const out = new Map<number, ForumMemberCard>();
      if (!list.length) return out;
      const rows = await queryForumDb(
        `SELECT id_member, member_name, real_name, avatar
           FROM {p}members WHERE id_member IN (${list.map(() => "?").join(", ")})`,
        list,
      );
      for (const r of rows) {
        out.set(Number(r.id_member), {
          memberId: Number(r.id_member),
          memberName: str(r.member_name),
          realName: str(r.real_name),
          avatar: r.avatar == null ? null : str(r.avatar),
        });
      }
      return out;
    },

    async listNewPms(afterId, limit) {
      const max = Math.max(1, Math.min(500, Math.floor(limit)));
      const rows = await queryForumDb(
        `SELECT pm.id_pm, pm.id_member_from, pm.msgtime, pm.subject, LEFT(pm.body, 2000) AS body
           FROM {p}personal_messages pm
          WHERE pm.id_pm > ?
          ORDER BY pm.id_pm ASC
          LIMIT ${max}`,
        [Math.max(0, Math.floor(afterId))],
      );
      const pms = rows.map(toPm);
      if (!pms.length) return [];
      const recipients = await queryForumDb(
        `SELECT id_pm, id_member FROM {p}pm_recipients
          WHERE deleted = 0 AND id_pm IN (${pms.map(() => "?").join(", ")})`,
        pms.map((p) => p.pmId),
      );
      const byPm = new Map<number, number[]>();
      for (const r of recipients) {
        const list = byPm.get(Number(r.id_pm)) ?? [];
        list.push(Number(r.id_member));
        byPm.set(Number(r.id_pm), list);
      }
      return pms.map((p) => ({ ...p, recipientIds: byPm.get(p.pmId) ?? [] }));
    },

    async maxPmId() {
      const rows = await queryForumDb(`SELECT COALESCE(MAX(id_pm), 0) AS max_id FROM {p}personal_messages`);
      return Number(rows[0]?.max_id) || 0;
    },
  };
  return gateway;
};
