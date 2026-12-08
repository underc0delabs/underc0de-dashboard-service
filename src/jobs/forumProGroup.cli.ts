/**
 * Sincronización manual del grupo PRO del foro.
 *   node build/jobs/forumProGroup.cli.js            → simulación (no cambia nada)
 *   node build/jobs/forumProGroup.cli.js --apply    → aplica (respeta el freno de bajas)
 *   node build/jobs/forumProGroup.cli.js --apply --max-removals=30
 */
import "dotenv/config";
import "../polyfills.js";
import "../modules/modelsRelations.js";
import { MongoUserRepository } from "../modules/users/infrastructure/repository/MongoUserRepository.js";
import { runForumProGroupSync } from "./forumProGroup.cron.js";

const apply = process.argv.includes("--apply");
const maxArg = process.argv.find((a) => a.startsWith("--max-removals="));
const maxRemovals = maxArg ? Number(maxArg.split("=")[1]) : undefined;

const r = await runForumProGroupSync(MongoUserRepository(), { apply, maxRemovals });
const { plan } = r;
console.log(apply ? "MODO: aplicar" : "MODO: simulación (no se cambió nada)");
console.log(`Ya en el grupo: ${plan.alreadyInGroup} | agregar: ${plan.add.length} | quitar: ${plan.remove.length}`);
console.log("Agregar:", plan.add.map((c) => c.memberName).join(", ") || "—");
console.log("Quitar:", plan.remove.map((c) => `${c.memberName}${c.before.idGroup === Number(process.env.FORUM_PRO_GROUP_ID) ? " (era su grupo principal)" : ""}`).join(", ") || "—");
console.log("PRO sin cuenta en el foro:", plan.unmatched.map((u) => u.username).join(", ") || "—");
console.log("Ambiguos (no se tocan):", plan.ambiguous.map((a) => `${a.user.username} → ${a.members.join(" / ")}`).join(", ") || "—");
if (r.removalsBlocked) console.log(`BAJAS BLOQUEADAS por el freno (${plan.remove.length} > límite). Usar --max-removals=N para confirmarlas.`);
if (apply) console.log(`Aplicado: +${r.added} -${r.removed} | sin aplicar por cambios concurrentes: ${r.skippedConcurrent}`);
process.exit(0);
