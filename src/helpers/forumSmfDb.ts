import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";

export type ForumDbConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  tablePrefix: string;
};

let pool: Pool | null = null;

export const getForumDbConfig = (): ForumDbConfig | null => {
  const host = process.env.FORUM_DB_HOST?.trim();
  const user = process.env.FORUM_DB_USER?.trim();
  const database = process.env.FORUM_DB_NAME?.trim();

  if (!host || !user || !database) {
    return null;
  }

  return {
    host,
    port: Number(process.env.FORUM_DB_PORT) || 3306,
    user,
    password: process.env.FORUM_DB_PASSWORD ?? "",
    database,
    tablePrefix: process.env.FORUM_DB_PREFIX?.trim() || "smf_",
  };
};

const getPool = (): Pool | null => {
  const config = getForumDbConfig();
  if (!config) {
    return null;
  }

  if (!pool) {
    pool = mysql.createPool({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.database,
      waitForConnections: true,
      connectionLimit: 4,
      // Va por túnel SSH: si está caído, fallar rápido en vez de colgar el request.
      connectTimeout: 3000,
      enableKeepAlive: true,
    });
  }

  return pool;
};

const table = (config: ForumDbConfig, name: string) =>
  `${config.tablePrefix}${name}`;

export const fetchTopicPosterTimes = async (
  topicIds: number[],
): Promise<Map<number, number>> => {
  const config = getForumDbConfig();
  const db = getPool();
  const result = new Map<number, number>();

  if (!config || !db || topicIds.length === 0) {
    return result;
  }

  const uniqueIds = [...new Set(topicIds.filter((id) => Number.isFinite(id) && id > 0))];
  if (uniqueIds.length === 0) {
    return result;
  }

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const topicsTable = table(config, "topics");
  const messagesTable = table(config, "messages");

  // SMF 2.x no tiene smf_topics.last_post_time: la última actividad sale de id_last_msg.
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT t.id_topic,
            COALESCE(NULLIF(ml.poster_time, 0), mf.poster_time, 0) AS poster_time
       FROM ${topicsTable} t
       LEFT JOIN ${messagesTable} ml ON ml.id_msg = t.id_last_msg
       LEFT JOIN ${messagesTable} mf ON mf.id_msg = t.id_first_msg
      WHERE t.id_topic IN (${placeholders})`,
    uniqueIds,
  );

  for (const row of rows) {
    const seconds = Number(row.poster_time);
    if (Number.isFinite(seconds) && seconds > 0) {
      result.set(Number(row.id_topic), Math.floor(seconds));
    }
  }

  return result;
};

export const fetchMessagePosterTimes = async (
  messageIds: number[],
): Promise<Map<number, number>> => {
  const config = getForumDbConfig();
  const db = getPool();
  const result = new Map<number, number>();

  if (!config || !db || messageIds.length === 0) {
    return result;
  }

  const uniqueIds = [...new Set(messageIds.filter((id) => Number.isFinite(id) && id > 0))];
  if (uniqueIds.length === 0) {
    return result;
  }

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const messagesTable = table(config, "messages");

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id_msg, poster_time
       FROM ${messagesTable}
      WHERE id_msg IN (${placeholders})`,
    uniqueIds,
  );

  for (const row of rows) {
    const seconds = Number(row.poster_time);
    if (Number.isFinite(seconds) && seconds > 0) {
      result.set(Number(row.id_msg), Math.floor(seconds));
    }
  }

  return result;
};

export type ForumMemberRow = {
  idMember: number;
  memberName: string;
  realName: string;
  email: string;
  isActivated: number;
  avatar: string | null;
};

/** true si la base del foro está configurada (FORUM_DB_*). */
export const isForumDbConfigured = (): boolean => getForumDbConfig() != null;

/**
 * Miembro del foro por email (para el login con Google/Apple). Devuelve null si
 * no hay ninguno; lanza si la base no está configurada o no responde.
 */
export const findForumMemberByEmail = async (
  email: string,
): Promise<ForumMemberRow | null> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) {
    throw new Error("Base del foro no configurada (FORUM_DB_*)");
  }
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id_member, member_name, real_name, email_address, is_activated, avatar
       FROM ${table(config, "members")}
      WHERE LOWER(email_address) = ?
      ORDER BY id_member ASC
      LIMIT 2`,
    [normalized],
  );
  if (rows.length === 0) return null;
  if (rows.length > 1) {
    // SMF no deja repetir email; si pasa, no adivinamos a cuál entrar.
    console.warn("[forumSmfDb] Más de un miembro con el mismo email; se usa el más antiguo");
  }
  const row = rows[0];
  return {
    idMember: Number(row.id_member),
    memberName: String(row.member_name ?? ""),
    realName: String(row.real_name ?? ""),
    email: String(row.email_address ?? ""),
    isActivated: Number(row.is_activated ?? 0),
    avatar: row.avatar != null ? String(row.avatar) : null,
  };
};

/**
 * Misma regla que checkBan() de api-foro (doLogin): baneado por nombre en
 * ban_groups, por id en ban_items, o con 35% o más de advertencias.
 */
export const isForumMemberBanned = async (member: ForumMemberRow): Promise<boolean> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) {
    throw new Error("Base del foro no configurada (FORUM_DB_*)");
  }
  const [groups] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS count FROM ${table(config, "ban_groups")}
      WHERE name = ? AND (expire_time != 0 OR expire_time > UNIX_TIMESTAMP())`,
    [member.realName],
  );
  if (Number(groups[0]?.count ?? 0) > 0) return true;

  const [items] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS count FROM ${table(config, "ban_items")} WHERE id_member = ?`,
    [member.idMember],
  );
  if (Number(items[0]?.count ?? 0) > 0) return true;

  const [warnings] = await db.query<RowDataPacket[]>(
    `SELECT warning FROM ${table(config, "members")} WHERE id_member = ? LIMIT 1`,
    [member.idMember],
  );
  if (warnings.length === 0) return true;
  return Number(warnings[0]?.warning ?? 0) >= 35;
};

/**
 * Totales públicos del foro (los mismos que muestra su pie de página): primer registro,
 * miembros, mensajes y temas (smf_settings) y conectados ahora (smf_log_online, sin bots).
 */
export const fetchCommunityRaw = async (): Promise<{
  firstRegisteredAt: number;
  totalMembers: number;
  totalMessages: number;
  totalTopics: number;
  onlineMembers: number;
  onlineGuests: number;
}> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) {
    throw new Error("Base del foro no configurada (FORUM_DB_*)");
  }
  const [settings] = await db.query<RowDataPacket[]>(
    `SELECT variable, value FROM ${table(config, "settings")}
      WHERE variable IN ('totalMembers', 'totalMessages', 'totalTopics')`,
  );
  const byName = new Map(settings.map((r) => [String(r.variable), Number(r.value)]));
  const [[first]] = await db.query<RowDataPacket[]>(
    `SELECT MIN(date_registered) AS first FROM ${table(config, "members")} WHERE date_registered > 0`,
  );
  const [[online]] = await db.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(id_member > 0), 0) AS members,
            COALESCE(SUM(id_member = 0 AND id_spider = 0), 0) AS guests
       FROM ${table(config, "log_online")}`,
  );
  return {
    firstRegisteredAt: Number(first?.first ?? 0),
    totalMembers: byName.get("totalMembers") ?? 0,
    totalMessages: byName.get("totalMessages") ?? 0,
    totalTopics: byName.get("totalTopics") ?? 0,
    onlineMembers: Number(online?.members ?? 0),
    onlineGuests: Number(online?.guests ?? 0),
  };
};
