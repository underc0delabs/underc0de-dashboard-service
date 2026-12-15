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

/**
 * Pool y nombres de tabla para otros lectores del foro (forumBrowse). null si la
 * base no está configurada (FORUM_DB_*). El prefijo viene de la configuración del
 * servidor, nunca del usuario.
 */
export const getForumDbAccess = (): { db: Pool; table: (name: string) => string } | null => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) return null;
  if (!/^[A-Za-z0-9_]*$/.test(config.tablePrefix)) {
    throw new Error("FORUM_DB_PREFIX inválido");
  }
  return { db, table: (name: string) => table(config, name) };
};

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
  /** date_registered (segundos): no cambia nunca, identifica al miembro aunque se reuse el id. */
  registeredAt?: number;
};

/** true si la base del foro está configurada (FORUM_DB_*). */
export const isForumDbConfigured = (): boolean => getForumDbConfig() != null;

/** Hay más de un miembro con el mismo email: no se adivina a cuál entrar. */
export class ForumEmailAmbiguousError extends Error {
  constructor() {
    super("Más de un miembro del foro con el mismo email");
    this.name = "ForumEmailAmbiguousError";
  }
}

const toForumMemberRow = (row: RowDataPacket): ForumMemberRow => ({
  idMember: Number(row.id_member),
  memberName: String(row.member_name ?? ""),
  realName: String(row.real_name ?? ""),
  email: String(row.email_address ?? ""),
  isActivated: Number(row.is_activated ?? 0),
  avatar: row.avatar != null ? String(row.avatar) : null,
  registeredAt: Number(row.date_registered ?? 0),
});

const requireForumDb = () => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) {
    throw new Error("Base del foro no configurada (FORUM_DB_*)");
  }
  return { config, db };
};

/**
 * Miembro del foro por email (para el login con Google/Apple). Devuelve null si
 * no hay ninguno; lanza si la base no está configurada o no responde, y
 * ForumEmailAmbiguousError si hay más de uno (SMF no lo impide del todo).
 */
export const findForumMemberByEmail = async (
  email: string,
): Promise<ForumMemberRow | null> => {
  const { config, db } = requireForumDb();
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;

  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id_member, member_name, real_name, email_address, is_activated, avatar, date_registered
       FROM ${table(config, "members")}
      WHERE LOWER(email_address) = ?
      ORDER BY id_member ASC
      LIMIT 2`,
    [normalized],
  );
  if (rows.length === 0) return null;
  if (rows.length > 1) {
    console.warn("[forumSmfDb] Más de un miembro con el mismo email: no se vincula por email");
    throw new ForumEmailAmbiguousError();
  }
  return toForumMemberRow(rows[0]);
};

/** Miembro del foro por id (vínculos ya hechos con Google/Apple). */
export const findForumMemberById = async (
  idMember: number,
): Promise<ForumMemberRow | null> => {
  const { config, db } = requireForumDb();
  if (!Number.isInteger(idMember) || idMember <= 0) return null;
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id_member, member_name, real_name, email_address, is_activated, avatar, date_registered
       FROM ${table(config, "members")}
      WHERE id_member = ?
      LIMIT 1`,
    [idMember],
  );
  return rows.length ? toForumMemberRow(rows[0]) : null;
};

/**
 * Miembros del foro cuyo member_name o email coinciden (sin distinguir mayúsculas) con
 * los dados. Solo para AVISAR en el alta desde el panel: nunca para vincular ni para
 * identificar a nadie (el foro no verifica el email al registrarse). Lanza si la base
 * no está configurada o no responde.
 */
export const findForumMembersByNameOrEmail = async (
  username: string,
  email: string,
  limit = 10,
): Promise<ForumMemberRow[]> => {
  const { config, db } = requireForumDb();
  const name = String(username ?? "").trim().toLowerCase();
  const mail = String(email ?? "").trim().toLowerCase();
  if (!name && !mail) return [];
  const max = Math.min(Math.max(Math.trunc(Number(limit)) || 1, 1), 50);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id_member, member_name, real_name, email_address, is_activated, avatar, date_registered
       FROM ${table(config, "members")}
      WHERE (? <> '' AND LOWER(member_name) = ?) OR (? <> '' AND LOWER(email_address) = ?)
      ORDER BY id_member ASC
      LIMIT ${max}`,
    [name, name, mail, mail],
  );
  return rows.map(toForumMemberRow);
};

/**
 * ¿Hay un miembro del foro, distinto de `excludeId`, con ese member_name o ese email?
 * (vínculo de cuentas: si lo hay, la cuenta de la app es ambigua). Lanza si la base no
 * está configurada o no responde.
 */
export const otherForumMemberMatches = async (
  username: string,
  email: string,
  excludeId: number,
): Promise<boolean> => {
  const { config, db } = requireForumDb();
  const name = String(username ?? "").trim();
  const mail = String(email ?? "").trim();
  if (!name && !mail) return false;
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id_member FROM ${table(config, "members")}
      WHERE id_member <> ? AND ((? <> '' AND member_name = ?) OR (? <> '' AND email_address = ?))
      LIMIT 1`,
    [excludeId, name, name, mail, mail],
  );
  return rows.length > 0;
};

export type ForumEmailVerificationRow = {
  email: string;
  verified: boolean;
};

/**
 * Estado del email de un miembro según api-foro (tabla {prefix}api_member_email,
 * ver api-foro/sql). api-foro anota ahí cada alta hecha por la API: verificada
 * solo si vino con la prueba firmada del login con Google/Apple. null = el
 * miembro no se registró por la API (alta web o cuenta vieja): su email no
 * está probado, porque el foro registra sin activación por email.
 * Lanza si la tabla no existe o no se puede leer: el login con Google/Apple no
 * vincula por email sin saberlo.
 */
export const fetchForumEmailVerification = async (
  idMember: number,
): Promise<ForumEmailVerificationRow | null> => {
  const { config, db } = requireForumDb();
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT email, verified
       FROM ${table(config, "api_member_email")}
      WHERE id_member = ?
      LIMIT 1`,
    [idMember],
  );
  if (rows.length === 0) return null;
  return {
    email: String(rows[0].email ?? ""),
    verified: Number(rows[0].verified ?? 0) === 1,
  };
};

/**
 * Baneado para el login con Google/Apple. Más estricto que checkBan() de
 * api-foro: un ban por nombre cuenta si no venció (expire_time NULL/0 =
 * permanente), cualquier ban_item con su id cuenta (aunque haya vencido: ante
 * la duda no se emite sesión) y también 35% o más de advertencias.
 */
export const isForumMemberBanned = async (member: ForumMemberRow): Promise<boolean> => {
  const { config, db } = requireForumDb();
  const [groups] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS count FROM ${table(config, "ban_groups")}
      WHERE name = ? AND (expire_time IS NULL OR expire_time = 0 OR expire_time > UNIX_TIMESTAMP())`,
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
 * Totales públicos del foro (los mismos que muestra su pie de página): miembros, mensajes y temas (smf_settings) y conectados ahora (smf_log_online, sin bots).
 *
 * `forumOnline`: el número de "conectados" tal cual lo muestra el foro: TODAS las filas
 * de smf_log_online dentro de la ventana del propio foro (`lastActive`, en minutos):
 * usuarios, invitados, gente de la app (sesiones "app<id_member>", que escribe
 * api-foro), buscadores y bots. Solo conteos: nunca IPs, sesiones ni URLs.
 */
export const fetchCommunityRaw = async (): Promise<{
  totalMembers: number;
  totalMessages: number;
  totalTopics: number;
  onlineMembers: number;
  onlineGuests: number;
  forumOnline: {
    total: number;
    members: number;
    guests: number;
    spiders: number;
    app: number;
    windowMinutes: number;
  };
}> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) {
    throw new Error("Base del foro no configurada (FORUM_DB_*)");
  }
  const [settings] = await db.query<RowDataPacket[]>(
    `SELECT variable, value FROM ${table(config, "settings")}
      WHERE variable IN ('totalMembers', 'totalMessages', 'totalTopics', 'lastActive')`,
  );
  const byName = new Map(settings.map((r) => [String(r.variable), Number(r.value)]));
  const windowMinutes = onlineWindowMinutes(byName.get("lastActive"));
  const [[online]] = await db.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(id_member > 0), 0) AS members,
            COALESCE(SUM(id_member = 0 AND id_spider = 0), 0) AS guests
       FROM ${table(config, "log_online")}`,
  );
  const [[all]] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(id_member > 0), 0) AS members,
            COALESCE(SUM(id_member = 0 AND id_spider = 0), 0) AS guests,
            COALESCE(SUM(id_member = 0 AND id_spider > 0), 0) AS spiders,
            COALESCE(SUM(id_member > 0 AND session LIKE 'app%' AND session REGEXP '^app[0-9]+$'), 0) AS app
       FROM ${table(config, "log_online")}
      WHERE log_time >= UNIX_TIMESTAMP() - ?`,
    [windowMinutes * 60],
  );
  return {
    totalMembers: byName.get("totalMembers") ?? 0,
    totalMessages: byName.get("totalMessages") ?? 0,
    totalTopics: byName.get("totalTopics") ?? 0,
    onlineMembers: Number(online?.members ?? 0),
    onlineGuests: Number(online?.guests ?? 0),
    forumOnline: {
      total: Number(all?.total ?? 0),
      members: Number(all?.members ?? 0),
      guests: Number(all?.guests ?? 0),
      spiders: Number(all?.spiders ?? 0),
      app: Number(all?.app ?? 0),
      windowMinutes,
    },
  };
};

/**
 * Miembros logueados conectados ahora (misma ventana que el foro), uno por miembro.
 * Privacidad: solo show_online = 1 y cuentas activadas; nunca se leen ip, url ni session
 * (session solo se compara contra el patrón de la app dentro de la consulta).
 * Solo lectura. Trae como mucho `limit` filas, primero la app y la actividad más reciente.
 */
export const fetchOnlineMembersRaw = async (
  limit: number,
): Promise<{
  windowMinutes: number;
  rows: Array<{ memberId: number; realName: string | null; memberName: string | null; avatar: string | null; lastSeen: number; inApp: boolean }>;
}> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) {
    throw new Error("Base del foro no configurada (FORUM_DB_*)");
  }
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(Number(limit)) || 1));
  const [settings] = await db.query<RowDataPacket[]>(
    `SELECT value FROM ${table(config, "settings")} WHERE variable = 'lastActive' LIMIT 1`,
  );
  const windowMinutes = onlineWindowMinutes(settings[0]?.value);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT lo.id_member AS id_member,
            MAX(lo.log_time) AS last_seen,
            MAX(CASE WHEN lo.session REGEXP '^app[0-9]+$' THEN 1 ELSE 0 END) AS in_app,
            mem.real_name AS real_name, mem.member_name AS member_name, mem.avatar AS avatar
       FROM ${table(config, "log_online")} lo
       JOIN ${table(config, "members")} mem ON mem.id_member = lo.id_member
      WHERE lo.id_member > 0
        AND lo.log_time >= UNIX_TIMESTAMP() - ?
        AND mem.show_online = 1
        AND mem.is_activated = 1
      GROUP BY lo.id_member, mem.real_name, mem.member_name, mem.avatar
      ORDER BY in_app DESC, last_seen DESC
      LIMIT ?`,
    [windowMinutes * 60, safeLimit],
  );
  return {
    windowMinutes,
    rows: rows.map((r) => ({
      memberId: Number(r.id_member),
      realName: r.real_name != null ? String(r.real_name) : null,
      memberName: r.member_name != null ? String(r.member_name) : null,
      avatar: r.avatar != null ? String(r.avatar) : null,
      lastSeen: Number(r.last_seen) || 0,
      inApp: Number(r.in_app) === 1,
    })),
  };
};

/**
 * Presencia de una lista de miembros (amigos de quien pregunta), en UNA consulta.
 * Devuelve show_online para que el llamador oculte a quien oculta su estado; nunca se leen
 * ip, url ni session (session solo se compara contra el patrón de la app dentro de la
 * consulta). Solo lectura, parametrizado; ids filtrados a enteros positivos (tope 1000).
 */
export const fetchMembersPresenceRaw = async (
  memberIds: number[],
): Promise<{
  windowMinutes: number;
  rows: Array<{ memberId: number; showOnline: boolean; lastSeen: number; inApp: boolean; lastLogin: number }>;
}> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) {
    throw new Error("Base del foro no configurada (FORUM_DB_*)");
  }
  const ids = [...new Set(memberIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))].slice(0, 1000);
  const [settings] = await db.query<RowDataPacket[]>(
    `SELECT value FROM ${table(config, "settings")} WHERE variable = 'lastActive' LIMIT 1`,
  );
  const windowMinutes = onlineWindowMinutes(settings[0]?.value);
  if (!ids.length) return { windowMinutes, rows: [] };
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT mem.id_member AS id_member, mem.show_online AS show_online, mem.last_login AS last_login,
            MAX(lo.log_time) AS last_seen,
            MAX(CASE WHEN lo.session REGEXP '^app[0-9]+$' THEN 1 ELSE 0 END) AS in_app
       FROM ${table(config, "members")} mem
       LEFT JOIN ${table(config, "log_online")} lo
         ON lo.id_member = mem.id_member AND lo.log_time >= UNIX_TIMESTAMP() - ?
      WHERE mem.id_member IN (?)
        AND mem.is_activated = 1
      GROUP BY mem.id_member, mem.show_online, mem.last_login`,
    [windowMinutes * 60, ids],
  );
  return {
    windowMinutes,
    rows: rows.map((r) => ({
      memberId: Number(r.id_member),
      showOnline: Number(r.show_online) === 1,
      lastSeen: Number(r.last_seen) || 0,
      inApp: Number(r.in_app) === 1,
      lastLogin: Number(r.last_login) || 0,
    })),
  };
};

/** Ventana de "conectados" del foro (lastActive, minutos). SMF usa 15 si no está; tope 30 días. */
export const onlineWindowMinutes = (raw: unknown): number => {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return 15;
  return Math.min(n, 30 * 24 * 60);
};

// ---------------------------------------------------------------------------
// Actividad del foro para gamificación y avisos de respuestas (solo lectura).
// Todas las consultas van parametrizadas; los ids se filtran a enteros positivos.
// ---------------------------------------------------------------------------

const ARGENTINA_OFFSET_SECONDS = 3 * 60 * 60;
const positiveIds = (ids: number[]) =>
  [...new Set(ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];

let recycleBoardCache: { at: number; id: number } | null = null;

/** Sección papelera (si está activa). Se cachea 10 minutos. */
const getRecycleBoardId = async (): Promise<number> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) return 0;
  if (recycleBoardCache && Date.now() - recycleBoardCache.at < 10 * 60_000) {
    return recycleBoardCache.id;
  }
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT variable, value FROM ${table(config, "settings")}
      WHERE variable IN ('recycle_enable', 'recycle_board')`,
  );
  const byName = new Map(rows.map((r) => [String(r.variable), String(r.value)]));
  const id = byName.get("recycle_enable") === "1" ? Number(byName.get("recycle_board")) || 0 : 0;
  recycleBoardCache = { at: Date.now(), id };
  return id;
};

export interface ForumMemberIdentity {
  memberId: number;
  memberName: string;
  email: string;
}

export interface ForumDailyActivityRow {
  memberId: number;
  /** "YYYY-MM-DD" en hora de Argentina. */
  day: string;
  topics: number;
  messages: number;
}

/**
 * Mensajes aprobados por miembro y día (hora de Argentina) entre dos instantes Unix
 * (segundos, [from, to)). Excluye la papelera. `topics` = mensajes que abrieron tema.
 */
export const fetchForumDailyActivity = async (
  fromUnix: number,
  toUnix: number,
): Promise<ForumDailyActivityRow[]> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) return [];
  const recycle = await getRecycleBoardId();
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT m.id_member,
            FLOOR((m.poster_time - ?) / 86400) AS dayn,
            SUM(m.id_msg = t.id_first_msg) AS topics,
            COUNT(*) AS messages
       FROM ${table(config, "messages")} m
       JOIN ${table(config, "topics")} t ON t.id_topic = m.id_topic
      WHERE m.poster_time >= ? AND m.poster_time < ?
        AND m.approved = 1 AND m.id_member > 0 AND m.id_board <> ?
      GROUP BY m.id_member, dayn`,
    [ARGENTINA_OFFSET_SECONDS, Math.floor(fromUnix), Math.floor(toUnix), recycle],
  );
  return rows.map((r) => ({
    memberId: Number(r.id_member),
    day: new Date(Number(r.dayn) * 86400_000).toISOString().slice(0, 10),
    topics: Number(r.topics) || 0,
    messages: Number(r.messages) || 0,
  }));
};

export const fetchForumMembersByIds = async (ids: number[]): Promise<ForumMemberIdentity[]> => {
  const config = getForumDbConfig();
  const db = getPool();
  const unique = positiveIds(ids);
  if (!config || !db || unique.length === 0) return [];
  const out: ForumMemberIdentity[] = [];
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id_member, member_name, email_address FROM ${table(config, "members")}
        WHERE id_member IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const r of rows) {
      out.push({
        memberId: Number(r.id_member),
        memberName: String(r.member_name ?? ""),
        email: String(r.email_address ?? ""),
      });
    }
  }
  return out;
};

export interface ForumLifetimeRow extends ForumMemberIdentity {
  posts: number;
  topics: number;
}

/**
 * Totales históricos de miembros buscados por nombre de usuario o email:
 * `posts` es el contador del foro y `topics` los temas aprobados que abrió.
 */
export const fetchForumLifetimeByIdentity = async (
  names: string[],
  emails: string[],
): Promise<ForumLifetimeRow[]> => {
  const config = getForumDbConfig();
  const db = getPool();
  const cleanNames = [...new Set(names.map((n) => n.trim()).filter((n) => n && n.length <= 80))].slice(0, 500);
  const cleanEmails = [...new Set(emails.map((e) => e.trim()).filter((e) => e && e.length <= 255))].slice(0, 500);
  if (!config || !db || (cleanNames.length === 0 && cleanEmails.length === 0)) return [];
  const where: string[] = [];
  const params: string[] = [];
  if (cleanNames.length) {
    where.push(`member_name IN (${cleanNames.map(() => "?").join(", ")})`);
    params.push(...cleanNames);
  }
  if (cleanEmails.length) {
    where.push(`email_address IN (${cleanEmails.map(() => "?").join(", ")})`);
    params.push(...cleanEmails);
  }
  const [members] = await db.query<RowDataPacket[]>(
    `SELECT id_member, member_name, email_address, posts FROM ${table(config, "members")}
      WHERE ${where.join(" OR ")}`,
    params,
  );
  const ids = positiveIds(members.map((m) => Number(m.id_member)));
  const topics = new Map<number, number>();
  if (ids.length) {
    const recycle = await getRecycleBoardId();
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id_member_started, COUNT(*) AS n FROM ${table(config, "topics")}
        WHERE id_member_started IN (${ids.map(() => "?").join(", ")})
          AND approved = 1 AND id_board <> ?
        GROUP BY id_member_started`,
      [...ids, recycle],
    );
    for (const r of rows) topics.set(Number(r.id_member_started), Number(r.n) || 0);
  }
  return members.map((m) => ({
    memberId: Number(m.id_member),
    memberName: String(m.member_name ?? ""),
    email: String(m.email_address ?? ""),
    posts: Math.max(0, Number(m.posts) || 0),
    topics: topics.get(Number(m.id_member)) ?? 0,
  }));
};

export interface ForumNewMessageRow {
  messageId: number;
  topicId: number;
  boardId: number;
  posterId: number;
  posterName: string;
  posterTime: number;
  isFirst: boolean;
  topicStarterId: number;
  topicTitle: string;
  replyCount: number;
  body: string;
  /** member_groups / deny_member_groups de la sección (texto de SMF, "36,18"). */
  boardMemberGroups?: string;
  boardDenyGroups?: string;
}

/** Último id de mensaje (para arrancar el cursor sin avisar el historial). */
export const fetchMaxForumMessageId = async (): Promise<number> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) throw new Error("Base del foro no configurada (FORUM_DB_*)");
  const [[row]] = await db.query<RowDataPacket[]>(
    `SELECT COALESCE(MAX(id_msg), 0) AS max_id FROM ${table(config, "messages")}`,
  );
  return Number(row?.max_id) || 0;
};

/**
 * Mensajes nuevos (id > afterId), aprobados, sin la papelera.
 *
 * Por defecto SOLO de secciones visibles para miembros comunes (member_groups
 * incluye 0). Con `includePrivate` trae también las privadas/PRO, con los
 * member_groups / deny_member_groups de la sección: quien llama TIENE que
 * verificar los permisos de cada destinatario antes de avisar (forumBoardAccess).
 */
export const fetchNewForumMessages = async (
  afterId: number,
  limit: number,
  opts: { includePrivate?: boolean } = {},
): Promise<ForumNewMessageRow[]> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) throw new Error("Base del foro no configurada (FORUM_DB_*)");
  const recycle = await getRecycleBoardId();
  const publicOnly = opts.includePrivate ? "" : "AND FIND_IN_SET('0', b.member_groups) > 0";
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT m.id_msg, m.id_topic, m.id_board, m.id_member, m.poster_name, m.poster_time,
            (m.id_msg = t.id_first_msg) AS is_first, t.id_member_started, t.num_replies,
            mf.subject AS topic_title, LEFT(m.body, 20000) AS body,
            b.member_groups AS board_member_groups, b.deny_member_groups AS board_deny_groups
       FROM ${table(config, "messages")} m
       JOIN ${table(config, "topics")} t ON t.id_topic = m.id_topic
       JOIN ${table(config, "boards")} b ON b.id_board = m.id_board
       LEFT JOIN ${table(config, "messages")} mf ON mf.id_msg = t.id_first_msg
      WHERE m.id_msg > ? AND m.approved = 1 AND m.id_board <> ?
        ${publicOnly}
      ORDER BY m.id_msg ASC
      LIMIT ?`,
    [Math.max(0, Math.floor(afterId)), recycle, Math.max(1, Math.min(500, Math.floor(limit)))],
  );
  return rows.map((r) => ({
    messageId: Number(r.id_msg),
    topicId: Number(r.id_topic),
    boardId: Number(r.id_board),
    posterId: Number(r.id_member) || 0,
    posterName: String(r.poster_name ?? ""),
    posterTime: Number(r.poster_time) || 0,
    isFirst: Number(r.is_first) === 1,
    topicStarterId: Number(r.id_member_started) || 0,
    topicTitle: String(r.topic_title ?? ""),
    replyCount: Number(r.num_replies) || 0,
    body: String(r.body ?? ""),
    boardMemberGroups: String(r.board_member_groups ?? ""),
    boardDenyGroups: String(r.board_deny_groups ?? ""),
  }));
};

/**
 * Grupos y estado de cada miembro, para los permisos de secciones privadas:
 * id_group + additional_groups (sin el grupo por mensajes), is_activated y
 * date_registered (para descartar vínculos a ids de miembro reusados).
 */
export const fetchForumMembersAccess = async (
  ids: number[],
): Promise<
  Array<{ memberId: number; idGroup: number; additionalGroups: string; isActivated: number; registeredAt: number }>
> => {
  const config = getForumDbConfig();
  const db = getPool();
  const unique = positiveIds(ids);
  if (!config || !db || unique.length === 0) return [];
  const out: Array<{
    memberId: number;
    idGroup: number;
    additionalGroups: string;
    isActivated: number;
    registeredAt: number;
  }> = [];
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT id_member, id_group, additional_groups, is_activated, date_registered
         FROM ${table(config, "members")}
        WHERE id_member IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    );
    for (const r of rows) {
      out.push({
        memberId: Number(r.id_member),
        idGroup: Number(r.id_group) || 0,
        additionalGroups: String(r.additional_groups ?? ""),
        isActivated: Number(r.is_activated),
        registeredAt: Number(r.date_registered) || 0,
      });
    }
  }
  return out;
};

/** Autor (id_member) de cada mensaje citado. */
export const fetchMessageAuthors = async (messageIds: number[]): Promise<Map<number, number>> => {
  const config = getForumDbConfig();
  const db = getPool();
  const unique = positiveIds(messageIds).slice(0, 1000);
  const out = new Map<number, number>();
  if (!config || !db || unique.length === 0) return out;
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id_msg, id_member FROM ${table(config, "messages")}
      WHERE id_msg IN (${unique.map(() => "?").join(", ")})`,
    unique,
  );
  for (const r of rows) out.set(Number(r.id_msg), Number(r.id_member) || 0);
  return out;
};

/** Menciones (@usuario) de cada mensaje: id_mentioned es el miembro mencionado. */
export const fetchMessageMentions = async (messageIds: number[]): Promise<Map<number, number[]>> => {
  const config = getForumDbConfig();
  const db = getPool();
  const unique = positiveIds(messageIds).slice(0, 1000);
  const out = new Map<number, number[]>();
  if (!config || !db || unique.length === 0) return out;
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT content_id, id_mentioned FROM ${table(config, "mentions")}
      WHERE content_type = 'msg' AND content_id IN (${unique.map(() => "?").join(", ")})`,
    unique,
  );
  for (const r of rows) {
    const list = out.get(Number(r.content_id)) ?? [];
    list.push(Number(r.id_mentioned));
    out.set(Number(r.content_id), list);
  }
  return out;
};

/**
 * Consulta de solo lectura a la base del foro con parámetros (para módulos que necesitan
 * tablas propias del foro, p. ej. la coordinación de mails). Lanza si no está configurada.
 * `{p}` en el SQL se reemplaza por el prefijo de tablas (smf_).
 */
export const queryForumDb = async (sql: string, params: unknown[] = []): Promise<RowDataPacket[]> => {
  const config = getForumDbConfig();
  const db = getPool();
  if (!config || !db) throw new Error("Base del foro no configurada (FORUM_DB_*)");
  if (!/^[a-z0-9_]{0,20}$/i.test(config.tablePrefix)) throw new Error("FORUM_DB_PREFIX inválido");
  const [rows] = await db.query<RowDataPacket[]>(sql.split("{p}").join(config.tablePrefix), params);
  return rows;
};
