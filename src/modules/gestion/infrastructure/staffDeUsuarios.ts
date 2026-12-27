import { QueryTypes } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";

/**
 * Qué cuentas de la app son staff (GestionStaff."usuarioId", solo el staff activo), para el listado de Usuarios del panel.
 * Solo devuelve el id del integrante del staff: ningún dato personal de la gestión.
 */

/** Subconsulta para filtrar Users por "es staff" (Sequelize.literal en `id IN (...)`). */
export const STAFF_USER_IDS_SQL = `SELECT "usuarioId" FROM "GestionStaff" WHERE "usuarioId" IS NOT NULL AND estado = 'activo'`;

/** usuarioId → staffId para estas cuentas (una sola consulta). */
export const staffIdsDeUsuarios = async (userIds: number[]): Promise<Map<number, number>> => {
  const ids = [...new Set(userIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = new Map<number, number>();
  if (!ids.length) return out;
  const rows = await sequelize.query<{ id: number; usuarioId: number }>(
    `SELECT id, "usuarioId" FROM "GestionStaff" WHERE "usuarioId" IN (:ids) AND estado = 'activo'`,
    { replacements: { ids }, type: QueryTypes.SELECT },
  );
  for (const r of rows) out.set(Number(r.usuarioId), Number(r.id));
  return out;
};

/** Agrega staffId / esStaff a cada usuario (objetos planos con id). */
export const marcarStaff = async <T extends { id?: unknown }>(users: T[]): Promise<Array<T & { staffId: number | null; esStaff: boolean }>> => {
  const map = await staffIdsDeUsuarios(users.map((u) => Number(u?.id)));
  return users.map((u) => {
    const staffId = map.get(Number(u?.id)) ?? null;
    return { ...u, staffId, esStaff: staffId !== null };
  });
};

/**
 * ¿Esta cuenta es del staff activo? Para la credencial del propio usuario
 * (GET /users/me) y su pase de Wallet. Si la consulta falla, false: la
 * credencial se ve como siempre.
 */
export const esStaffDeUsuario = async (userId: unknown): Promise<boolean> => {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return false;
  try {
    const map = await staffIdsDeUsuarios([id]);
    return map.has(id);
  } catch (e: any) {
    console.warn("[staff] no se pudo saber si es staff:", e?.message ?? e);
    return false;
  }
};

type CumpleMiembro = { id: number | string; birthday: string; [k: string]: unknown };

const nombreSinRepetir = (name?: string | null, lastname?: string | null): string => {
  const n = String(name ?? "").trim();
  const l = String(lastname ?? "").trim();
  if (!n) return l;
  if (!l || n === l || n.endsWith(l)) return n;
  return `${n} ${l}`;
};

/**
 * Cumpleaños del panel (GET /admin/users/birthdays):
 *  - cada miembro lleva esStaff, staffId y fuente "miembro";
 *  - una persona del staff activa con fecha de nacimiento que no aparece como miembro:
 *      · con cuenta vinculada y activa (pero sin fecha en la app) → item de miembro con la fecha del staff;
 *      · sin cuenta (o con la cuenta inactiva) → { id: "staff-<id>", username: null, fuente: "staff", … }.
 * Una sola entrada por persona: si el miembro ya tiene fecha, gana la suya.
 */
export const cumplesConStaff = async <T extends CumpleMiembro>(list: T[]): Promise<Array<Record<string, unknown>>> => {
  const marcados = (await marcarStaff(list)).map((u) => ({ ...u, fuente: "miembro" }));
  const presentes = new Set(list.map((u) => Number(u.id)));
  const rows = await sequelize.query<any>(
    `SELECT s.id, s."nombreApellido", s.telefono, to_char(s."fechaNacimiento", 'YYYY-MM-DD') AS birthday,
            u.id AS "uId", u.username, u.name, u.lastname, u.phone, u.country
       FROM "GestionStaff" s
       LEFT JOIN "Users" u ON u.id = s."usuarioId" AND u.status = true
      WHERE s.estado = 'activo' AND s."fechaNacimiento" IS NOT NULL
      ORDER BY s."nombreApellido" ASC, s.id ASC`,
    { type: QueryTypes.SELECT },
  );
  const extra: Array<Record<string, unknown>> = [];
  for (const r of rows) {
    const staffId = Number(r.id);
    if (r.uId !== null && r.uId !== undefined) {
      const uid = Number(r.uId);
      if (presentes.has(uid)) continue;
      extra.push({
        id: uid,
        username: r.username,
        name: r.name,
        lastname: r.lastname,
        displayName: nombreSinRepetir(r.name, r.lastname) || r.nombreApellido,
        phone: String(r.phone ?? "").trim() || String(r.telefono ?? "").trim() || null,
        birthday: r.birthday,
        country: String(r.country ?? "").trim() || null,
        staffId,
        esStaff: true,
        fuente: "miembro",
      });
      continue;
    }
    extra.push({
      id: `staff-${staffId}`,
      username: null,
      name: r.nombreApellido,
      lastname: null,
      displayName: r.nombreApellido,
      phone: String(r.telefono ?? "").trim() || null,
      birthday: r.birthday,
      country: null,
      staffId,
      esStaff: true,
      fuente: "staff",
    });
  }
  return [...marcados, ...extra];
};
