import cron from "node-cron";
import { QueryTypes } from "sequelize";
import { sequelize } from "../server/DbConnection.js";
import type { IUserRepository } from "../modules/users/core/repository/IMongoUserRepository.js";
import { planProGroupSync, type MemberGroupChange, type ProGroupPlan } from "../modules/forumProGroup/core/proGroupSync.js";
import {
  ForumProGroupGateway,
  type IForumProGroupGateway,
} from "../modules/forumProGroup/infrastructure/forumProGroupGateway.js";

/**
 * Mantiene el grupo "Underc0de PRO" del foro igual a los usuarios con PRO en la app
 * (misma regla que el dashboard: listSubscriptionCandidates → vip).
 *
 * Opt-in: FORUM_PRO_GROUP_SYNC_ENABLED=true y FORUM_PRO_GROUP_ID (id del grupo en SMF).
 * Cada FORUM_PRO_GROUP_SYNC_CRON (default cada 15 min).
 *
 * Freno de seguridad: si una corrida tiene que quitar más de FORUM_PRO_GROUP_MAX_REMOVALS
 * (default 10) cuentas, no quita ninguna y lo avisa en el log (protege ante un error de
 * datos que vacíe el grupo). Las altas se aplican igual.
 */
export interface ProGroupSyncResult {
  plan: ProGroupPlan;
  added: number;
  removed: number;
  skippedConcurrent: number;
  removalsBlocked: boolean;
}

const logChange = async (change: MemberGroupChange, applied: boolean) => {
  await sequelize.query(
    `INSERT INTO "ForumProGroupChanges"
       ("idMember", "memberName", action, "appUserId", "beforeIdGroup", "beforeAdditionalGroups",
        "afterIdGroup", "afterAdditionalGroups", applied, "createdAt")
     VALUES (:idMember, :memberName, :action, :appUserId, :beforeIdGroup, :beforeAdditional,
             :afterIdGroup, :afterAdditional, :applied, NOW())`,
    {
      type: QueryTypes.INSERT,
      replacements: {
        idMember: change.idMember,
        memberName: change.memberName.slice(0, 255),
        action: change.action,
        appUserId: change.appUserId,
        beforeIdGroup: change.before.idGroup,
        beforeAdditional: change.before.additionalGroups,
        afterIdGroup: change.after.idGroup,
        afterAdditional: change.after.additionalGroups,
        applied,
      },
    },
  );
};

export const getProGroupId = (): number | null => {
  const id = Number(process.env.FORUM_PRO_GROUP_ID);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export const runForumProGroupSync = async (
  userRepository: IUserRepository,
  options: { apply: boolean; maxRemovals?: number; gateway?: IForumProGroupGateway },
): Promise<ProGroupSyncResult> => {
  const groupId = getProGroupId();
  if (!groupId) throw new Error("FORUM_PRO_GROUP_ID no configurado");
  const gateway = options.gateway ?? ForumProGroupGateway();
  if (!gateway.isConfigured()) throw new Error("Escritura del foro no configurada (FORUM_DB_WRITE_*)");
  if (typeof userRepository.listSubscriptionCandidates !== "function") {
    throw new Error("userRepository sin listSubscriptionCandidates");
  }

  const candidates = await userRepository.listSubscriptionCandidates({});
  const proUsers = candidates
    .filter((u: any) => u?.vip)
    .map((u: any) => ({ id: Number(u.id), username: u.username ?? null }));

  const [current, matches] = await Promise.all([
    gateway.membersInGroup(groupId),
    gateway.membersByNames(proUsers.map((u) => u.username ?? "")),
  ]);
  const plan = planProGroupSync(proUsers, matches, current, groupId);

  const maxRemovals = options.maxRemovals ?? (Number(process.env.FORUM_PRO_GROUP_MAX_REMOVALS) || 10);
  const removalsBlocked = plan.remove.length > maxRemovals;
  const result: ProGroupSyncResult = { plan, added: 0, removed: 0, skippedConcurrent: 0, removalsBlocked };
  if (!options.apply) return result;

  const toApply = removalsBlocked ? plan.add : [...plan.add, ...plan.remove];
  for (const change of toApply) {
    const applied = await gateway.applyChange(change);
    await logChange(change, applied);
    if (!applied) result.skippedConcurrent += 1;
    else if (change.action === "add") result.added += 1;
    else result.removed += 1;
  }
  return result;
};

export function startForumProGroupCron(userRepository: IUserRepository) {
  if (process.env.FORUM_PRO_GROUP_SYNC_ENABLED !== "true") return;
  if (!getProGroupId()) {
    console.error("[FORUM-PRO] FORUM_PRO_GROUP_ID no configurado: cron desactivado");
    return;
  }
  const expression = process.env.FORUM_PRO_GROUP_SYNC_CRON?.trim() || "*/15 * * * *";
  if (!cron.validate(expression)) {
    console.error(`[FORUM-PRO] Expresión cron inválida: ${expression}`);
    return;
  }
  let running = false;
  cron.schedule(
    expression,
    async () => {
      if (running) return;
      running = true;
      try {
        const r = await runForumProGroupSync(userRepository, { apply: true });
        if (r.added || r.removed || r.skippedConcurrent || r.removalsBlocked) {
          console.info(
            `[FORUM-PRO] Grupo PRO: +${r.added} -${r.removed} (sin aplicar por cambios concurrentes: ${r.skippedConcurrent})`,
          );
        }
        if (r.removalsBlocked) {
          console.error(
            `[FORUM-PRO] ALERTA: había que quitar ${r.plan.remove.length} cuentas del grupo PRO (límite ${process.env.FORUM_PRO_GROUP_MAX_REMOVALS || 10}). No se quitó ninguna: revisar.`,
          );
        }
      } catch (error) {
        console.error("[FORUM-PRO] Sincronización del grupo PRO falló:", error instanceof Error ? error.message : error);
      } finally {
        running = false;
      }
    },
    { timezone: "America/Argentina/Buenos_Aires" },
  );
  console.info(`[FORUM-PRO] Sincronización del grupo PRO activa (${expression})`);
}
