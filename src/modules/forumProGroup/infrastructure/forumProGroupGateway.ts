import mysql, { type Pool, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { getForumDbConfig } from "../../../helpers/forumSmfDb.js";
import type { ForumMemberGroups, MemberGroupChange } from "../core/proGroupSync.js";

/**
 * Acceso de ESCRITURA al foro, solo para el grupo PRO. Usa un usuario de MySQL aparte
 * (FORUM_DB_WRITE_USER / FORUM_DB_WRITE_PASSWORD) que únicamente puede leer y modificar
 * id_group / additional_groups de smf_members (permisos por columna). Mismo host, puerto
 * y base que la conexión de solo lectura (túnel SSH).
 */
let pool: Pool | null = null;

const getWritePool = (): Pool | null => {
  const base = getForumDbConfig();
  const user = process.env.FORUM_DB_WRITE_USER?.trim();
  if (!base || !user) return null;
  if (!pool) {
    pool = mysql.createPool({
      host: base.host,
      port: base.port,
      user,
      password: process.env.FORUM_DB_WRITE_PASSWORD ?? "",
      database: base.database,
      waitForConnections: true,
      connectionLimit: 2,
      connectTimeout: 3000,
    });
  }
  return pool;
};

const membersTable = () => `${getForumDbConfig()?.tablePrefix ?? "smf_"}members`;

const toMember = (r: RowDataPacket): ForumMemberGroups => ({
  idMember: Number(r.id_member),
  memberName: String(r.member_name ?? ""),
  idGroup: Number(r.id_group ?? 0),
  additionalGroups: String(r.additional_groups ?? ""),
});

export interface IForumProGroupGateway {
  isConfigured(): boolean;
  membersInGroup(groupId: number): Promise<ForumMemberGroups[]>;
  membersByNames(names: string[]): Promise<ForumMemberGroups[]>;
  /** Aplica el cambio solo si la cuenta sigue igual que al planificar. true = aplicado. */
  applyChange(change: MemberGroupChange): Promise<boolean>;
}

export const ForumProGroupGateway = (): IForumProGroupGateway => ({
  isConfigured: () => getWritePool() !== null,

  async membersInGroup(groupId) {
    const db = getWritePool();
    if (!db) throw new Error("Escritura del foro no configurada (FORUM_DB_WRITE_*)");
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id_member, member_name, id_group, additional_groups FROM ${membersTable()}
        WHERE id_group = ? OR FIND_IN_SET(?, additional_groups) > 0`,
      [groupId, String(groupId)],
    );
    return rows.map(toMember);
  },

  async membersByNames(names) {
    const db = getWritePool();
    if (!db) throw new Error("Escritura del foro no configurada (FORUM_DB_WRITE_*)");
    const clean = [...new Set(names.map((n) => String(n ?? "").trim()).filter(Boolean))];
    const out: ForumMemberGroups[] = [];
    // La collation del foro (utf8mb3_general_ci) ya compara sin mayúsculas ni tildes;
    // la coincidencia exacta se vuelve a verificar en planProGroupSync.
    for (let i = 0; i < clean.length; i += 300) {
      const chunk = clean.slice(i, i + 300);
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT id_member, member_name, id_group, additional_groups FROM ${membersTable()}
          WHERE member_name IN (?)`,
        [chunk],
      );
      out.push(...rows.map(toMember));
    }
    return out;
  },

  async applyChange(change) {
    const db = getWritePool();
    if (!db) throw new Error("Escritura del foro no configurada (FORUM_DB_WRITE_*)");
    const [result] = await db.query<ResultSetHeader>(
      `UPDATE ${membersTable()} SET id_group = ?, additional_groups = ?
        WHERE id_member = ? AND id_group = ? AND additional_groups = ?`,
      [
        change.after.idGroup,
        change.after.additionalGroups,
        change.idMember,
        change.before.idGroup,
        change.before.additionalGroups,
      ],
    );
    return result.affectedRows === 1;
  },
});
