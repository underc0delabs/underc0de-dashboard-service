/**
 * SOLO LECTURA. Cuántos usuarios perderían PRO con la regla "Empresa Amiga no da PRO".
 *
 * Lee todas las suscripciones de Mercado Pago (GET /preapproval/search, igual que el sync) y las
 * suscripciones/usuarios de la base. No escribe nada, no manda emails ni push. Imprime solo ids
 * internos y conteos (sin emails ni nombres).
 *
 * Correr en el VPS, desde la carpeta de la API (donde están build/, node_modules y .env):
 *   NODE_ENV=production node scripts/impacto-empresa-amiga.mjs
 * Sirve antes del deploy (usa el build actual + una copia de la regla) y después (usa la regla
 * del build nuevo, build/modules/subscriptionPlan/core/domain/mpPlanKind.js).
 */
import "dotenv/config";
import path from "path";
import { pathToFileURL } from "url";

const fromBuild = (rel) => import(pathToFileURL(path.resolve(process.cwd(), "build", rel)).href);

// --- Regla: la del build si ya está deployada; si no, copia fiel de mpPlanKind.ts ---------------
let classify;
let ruleSource = "build";
try {
  const mod = await fromBuild("modules/subscriptionPlan/core/domain/mpPlanKind.js");
  classify = (d) => mod.classifyMpPreapproval(d, mod.readMpPlanKindConfig());
} catch {
  ruleSource = "copia-en-script";
  const csv = (v) => String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const EMP = process.env.MP_EMPRESA_AMIGA_PLAN_IDS?.trim()
    ? csv(process.env.MP_EMPRESA_AMIGA_PLAN_IDS)
    : ["a050af34a38f44dbbe2d8f86e5e298b5"];
  const PRO = process.env.MP_PRO_PLAN_IDS?.trim()
    ? csv(process.env.MP_PRO_PLAN_IDS)
    : ["eaeae5ad59724e12b1a27bc361f91f94", "2c9380849007280c01903e5c9bfe0ee7"];
  const MIN = Number(process.env.MP_EMPRESA_AMIGA_MIN_AMOUNT) > 0 ? Number(process.env.MP_EMPRESA_AMIGA_MIN_AMOUNT) : 15000;
  const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  classify = (d) => {
    const planId = d?.preapproval_plan_id ? String(d.preapproval_plan_id).trim() : null;
    const reason = typeof d?.reason === "string" ? d.reason.trim() : "";
    const n = Number(d?.auto_recurring?.transaction_amount);
    const amount = Number.isFinite(n) && n > 0 ? n : null;
    if (planId && EMP.includes(planId)) return { kind: "empresa_amiga", signal: "plan_id_empresa" };
    if (planId && PRO.includes(planId)) return { kind: "pro", signal: "plan_id_pro" };
    if (amount != null && amount >= MIN) return { kind: "empresa_amiga", signal: "amount_empresa" };
    if (reason && /empresa\s*amiga/.test(norm(reason))) return { kind: "empresa_amiga", signal: "reason_empresa" };
    if (!planId && reason && norm(reason) === norm("Membresía Underc0de PRO")) return { kind: "pro", signal: "own_checkout_reason" };
    if (amount != null) return { kind: "pro", signal: "amount_pro" };
    return { kind: null, signal: "unknown" };
  };
}

const { sequelize } = await fromBuild("server/DbConnection.js");
const { MercadoPagoHttpGateway } = await fromBuild(
  "services/mercadopagoService/infrastructure/gateway/mercadoPagoHttpGateway.js"
);

const q = async (sql) => (await sequelize.query(sql))[0];
const isInternal = (id) => /^(admin-|owner-)/.test(String(id ?? ""));
const isApple = (p) => String(p.provider ?? "") === "apple" || String(p.mpPreapprovalId ?? "").startsWith("apple-");

// --- Mercado Pago ---------------------------------------------------------------------------
const mpList = await MercadoPagoHttpGateway().getSuscriptions();
const mpById = new Map();
const signals = {};
for (const s of mpList) {
  const c = classify(s);
  mpById.set(String(s.id), { status: String(s.status ?? ""), ...c });
  const key = `${s.status}:${c.kind ?? "desconocido"}:${c.signal}`;
  signals[key] = (signals[key] ?? 0) + 1;
}

// --- Base -----------------------------------------------------------------------------------
const plans = await q(`SELECT id, "userId", status::text AS status, provider::text AS provider,
  "mpPreapprovalId", "nextPaymentDate" FROM "SubscriptionPlans" WHERE "userId" IS NOT NULL`);
const proUsers = await q(`SELECT id FROM "Users" WHERE is_pro = true`);
const byUser = new Map();
for (const p of plans) {
  const list = byUser.get(Number(p.userId)) ?? [];
  list.push(p);
  byUser.set(Number(p.userId), list);
}

const now = Date.now();
const losing = [];
const empresaAndPro = [];
let ambiguous = 0;
const candidateUserIds = new Set([
  ...proUsers.map((u) => Number(u.id)),
  ...plans.filter((p) => p.status === "ACTIVE").map((p) => Number(p.userId)),
]);
for (const userId of candidateUserIds) {
  const list = byUser.get(userId) ?? [];
  const actives = list.filter((p) => p.status === "ACTIVE");
  const mpActives = actives.filter((p) => !isInternal(p.mpPreapprovalId) && !isApple(p));
  const kindOf = (p) => mpById.get(String(p.mpPreapprovalId))?.kind ?? null; // null = desconocido
  const empresaActive = mpActives.filter((p) => kindOf(p) === "empresa_amiga");
  if (!empresaActive.length) continue;

  const keepsByInternal = actives.some((p) => isInternal(p.mpPreapprovalId));
  const keepsByApple = actives.some(isApple);
  const keepsByMpPro = mpActives.some((p) => kindOf(p) !== "empresa_amiga");
  if (mpActives.some((p) => kindOf(p) == null)) ambiguous++;
  const keepsByCancelledPeriod = list.some(
    (p) =>
      p.status === "CANCELLED" &&
      !isInternal(p.mpPreapprovalId) &&
      mpById.get(String(p.mpPreapprovalId))?.kind !== "empresa_amiga" &&
      p.nextPaymentDate &&
      new Date(p.nextPaymentDate).getTime() > now
  );
  if (keepsByInternal || keepsByApple || keepsByMpPro || keepsByCancelledPeriod) {
    empresaAndPro.push(userId);
  } else {
    losing.push(userId);
  }
}

const empresaMp = [...mpById.values()].filter((v) => v.kind === "empresa_amiga" && v.status === "authorized").length;
const empresaRows = plans.filter((p) => mpById.get(String(p.mpPreapprovalId))?.kind === "empresa_amiga" && p.status === "ACTIVE").length;

console.log(JSON.stringify({
  generatedAt: new Date().toISOString(),
  reglaUsada: ruleSource,
  mp: { preapprovals: mpList.length, porEstadoTipoSenal: signals, empresaAmigaAutorizadas: empresaMp },
  base: { empresaAmigaActivasConUsuario: empresaRows },
  perderianPro: { total: losing.length, userIds: losing.sort((a, b) => a - b) },
  tienenEmpresaYsiguenPro: { total: empresaAndPro.length, userIds: empresaAndPro.sort((a, b) => a - b) },
  usuariosConTipoDesconocido_seMantienenPro: ambiguous,
}, null, 2));
await sequelize.close();
process.exit(0);
