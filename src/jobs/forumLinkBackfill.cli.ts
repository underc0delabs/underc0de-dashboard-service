/**
 * Vinculación inicial cuenta de la app ↔ miembro del foro (tabla ForumAccountLinks).
 *   node build/jobs/forumLinkBackfill.cli.js                 → simulación (no cambia nada)
 *   node build/jobs/forumLinkBackfill.cli.js --apply         → crea los vínculos
 *   node build/jobs/forumLinkBackfill.cli.js --link=APP_ID:ID_MEMBER --apply
 *        → vínculo manual de una cuenta (por ejemplo, creada desde el panel antes de
 *          que la persona tuviera cuenta del foro). Verificá antes que sea la misma persona.
 *          Mismas validaciones que el panel (manualForumLink.checkManualLink); desde el
 *          panel queda auditado: preferí Usuarios → Vincular con el foro.
 *
 * Regla automática (forumLinkPolicy.backfillChoice): solo si exactamente un miembro que
 * coincide por username o email ya existía al crear la cuenta. Solo imprime totales.
 */
import "dotenv/config";
import "../polyfills.js";
import { QueryTypes } from "sequelize";
import { sequelize } from "../server/DbConnection.js";
import { getForumDbAccess, findForumMemberById } from "../helpers/forumSmfDb.js";
import { backfillChoice, ForumMember } from "../modules/forumLink/core/forumLinkPolicy.js";
import { checkManualLink, ForumLinkError } from "../modules/forumLink/core/manualForumLink.js";
import { ForumLinkRepository } from "../modules/forumLink/infrastructure/forumLinkRepository.js";

const apply = process.argv.includes("--apply");
const manual = process.argv.find((a) => a.startsWith("--link="));
const links = ForumLinkRepository();

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();

const main = async () => {
  if (manual) {
    const m = /^--link=(\d+):(\d+)$/.exec(manual);
    if (!m) throw new Error("Formato: --link=APP_USER_ID:ID_MEMBER");
    let checked;
    try {
      checked = await checkManualLink(
        {
          findUser: async (id) => {
            const rows = await sequelize.query<any>(`SELECT id, username, status FROM "Users" WHERE id = :id`, {
              replacements: { id },
              type: QueryTypes.SELECT,
            });
            return rows.length ? { id: Number(rows[0].id), username: rows[0].username, status: rows[0].status } : null;
          },
          findMember: async (id) => {
            const row = await findForumMemberById(id);
            return row
              ? {
                  idMember: row.idMember,
                  memberName: row.memberName,
                  email: row.email,
                  registeredAt: Number(row.registeredAt ?? 0),
                  isActivated: row.isActivated,
                }
              : null;
          },
          links,
        },
        m[1],
        m[2],
      );
    } catch (e) {
      if (e instanceof ForumLinkError) throw new Error(`${e.message} (${e.reason})`);
      throw e;
    }
    const { link } = checked;
    console.log(`Vincular cuenta ${link.appUserId} ↔ miembro ${link.forumMemberId}`);
    if (apply) {
      const ok = await links.create(link, "cli");
      console.log(ok ? "Vinculado" : "No se pudo (ya existía un vínculo)");
    }
    return;
  }

  const users = await sequelize.query<any>(
    `SELECT u.id, u.username, u.email, u.status, u."createdAt" FROM "Users" u
      WHERE NOT EXISTS (SELECT 1 FROM "ForumAccountLinks" l WHERE l."appUserId" = u.id)`,
    { type: QueryTypes.SELECT },
  );
  const forum = getForumDbAccess();
  if (!forum) throw new Error("Base del foro no configurada");
  const [rows] = await forum.db.query<any[]>(
    `SELECT id_member, member_name, email_address, date_registered FROM ${forum.table("members")}`,
  );
  const byName = new Map<string, ForumMember | null>();
  const byEmail = new Map<string, ForumMember | null>();
  const put = (map: Map<string, ForumMember | null>, key: string, m: ForumMember) => {
    if (!key) return;
    // Clave repetida (p. ej. dos miembros con el mismo email): no se adivina.
    map.set(key, map.has(key) ? null : m);
  };
  for (const r of rows as any[]) {
    const m: ForumMember = {
      idMember: Number(r.id_member),
      memberName: String(r.member_name ?? ""),
      email: String(r.email_address ?? ""),
      registeredAt: Number(r.date_registered ?? 0),
    };
    put(byName, norm(m.memberName), m);
    put(byEmail, norm(m.email), m);
  }
  const taken = new Set<number>(
    (
      await sequelize.query<any>(`SELECT "forumMemberId" FROM "ForumAccountLinks"`, { type: QueryTypes.SELECT })
    ).map((r: any) => Number(r.forumMemberId)),
  );

  const stats: Record<string, number> = {};
  const inc = (k: string) => (stats[k] = (stats[k] ?? 0) + 1);
  // Primera pasada: elección por cuenta. Un miembro elegido por más de una cuenta no
  // se vincula a ninguna (queda para --link).
  const chosen: Array<{ userId: number; member: ForumMember }> = [];
  const perMember = new Map<number, number>();
  for (const u of users) {
    inc("cuentas_sin_vinculo");
    const created = new Date(u.createdAt).getTime();
    const choice = backfillChoice(
      { id: Number(u.id), username: u.username, email: u.email, status: u.status, createdAtMs: created },
      byName.get(norm(u.username)) ?? null,
      byEmail.get(norm(u.email)) ?? null,
    );
    if (!choice.member) {
      inc(`sin_vincular_${choice.reason}`);
      continue;
    }
    chosen.push({ userId: Number(u.id), member: choice.member });
    perMember.set(choice.member.idMember, (perMember.get(choice.member.idMember) ?? 0) + 1);
  }
  for (const { userId, member } of chosen) {
    if ((perMember.get(member.idMember) ?? 0) > 1) {
      inc("sin_vincular_miembro_de_varias_cuentas");
      continue;
    }
    if (taken.has(member.idMember)) {
      inc("sin_vincular_miembro_ya_usado");
      continue;
    }
    inc("vincular");
    if (apply) {
      const ok = await links.create(
        { appUserId: userId, forumMemberId: member.idMember, forumRegisteredAt: member.registeredAt },
        "backfill",
      );
      inc(ok ? "vinculadas" : "fallo_unico");
    }
  }
  console.log(apply ? "MODO: aplicar" : "MODO: simulación (no se cambió nada)");
  console.log(JSON.stringify(stats, null, 1));
};

main()
  .then(() => sequelize.close())
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("ERROR", e?.message ?? e);
    process.exit(1);
  });
