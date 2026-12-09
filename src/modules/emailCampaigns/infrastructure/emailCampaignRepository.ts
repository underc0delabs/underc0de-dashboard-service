import { QueryTypes, Transaction } from "sequelize";
import { sequelize } from "../../../server/DbConnection.js";
import { Audience, CampaignInput, SQL_SIMPLE_EMAIL_RE } from "../core/campaignInput.js";

/**
 * Acceso a datos del motor de mails (SQL con parámetros; compatible con Postgres 9.2).
 * Las condiciones de audiencia son textos fijos elegidos por clave: nada que venga del
 * pedido se concatena en el SQL.
 */

// "Inactivos" solo cuando hay historial de actividad suficiente (la tabla existe desde el
// 2026-12-08): antes de eso la audiencia queda vacía en vez de incluir a usuarios activos.
const AUDIENCE_SQL: Record<Audience, string> = {
  all: "TRUE",
  not_pro: "u.is_pro IS NOT TRUE",
  no_push: `(u."fcmToken" IS NULL OR u."fcmToken" = '')`,
  inactive_30: `EXISTS (SELECT 1 FROM "UserDailyActivity" h WHERE h.date <= (NOW() - INTERVAL '30 days')::date) AND u."createdAt" < NOW() - INTERVAL '30 days' AND NOT EXISTS (SELECT 1 FROM "UserDailyActivity" a WHERE a."userId" = u.id AND a.date > (NOW() - INTERVAL '30 days')::date)`,
  inactive_90: `EXISTS (SELECT 1 FROM "UserDailyActivity" h WHERE h.date <= (NOW() - INTERVAL '90 days')::date) AND u."createdAt" < NOW() - INTERVAL '90 days' AND NOT EXISTS (SELECT 1 FROM "UserDailyActivity" a WHERE a."userId" = u.id AND a.date > (NOW() - INTERVAL '90 days')::date)`,
};

/** Un destinatario por email (el usuario más viejo), sin bajas ni mails recientes. */
const recipientsSql = (audience: Audience) => `
  SELECT x.id AS "userId", x.email FROM (
    SELECT DISTINCT ON (lower(trim(u.email))) u.id, lower(trim(u.email)) AS email
    FROM "Users" u
    WHERE u.status = TRUE
      AND u.email IS NOT NULL
      AND lower(trim(u.email)) ~ '${SQL_SIMPLE_EMAIL_RE}'
      AND (${AUDIENCE_SQL[audience]})
    ORDER BY lower(trim(u.email)), u.id
  ) x
  WHERE NOT EXISTS (SELECT 1 FROM "EmailUnsubscribes" s WHERE s.email = x.email)
    AND NOT EXISTS (
      SELECT 1 FROM "EmailDeliveries" d
      WHERE d.email = x.email
        AND (d."campaignId" = :campaignId
             OR d.status IN ('pending', 'processing')
             OR (d.status = 'sent' AND d."sentAt" > NOW() - :minDays * INTERVAL '1 day'))
    )`;

export type CampaignRow = CampaignInput & {
  id: number;
  status: string;
  createdBy: number | null;
  totalRecipients: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CampaignStats = { pending: number; sent: number; failed: number; skipped: number; unsubscribed: number };

const CAMPAIGN_COLUMNS = `id, name, subject, preheader, heading, body, "ctaLabel", "ctaUrl", audience, status,
  "createdBy", "totalRecipients", "startedAt", "finishedAt", "createdAt", "updatedAt"`;

export const emailCampaignRepository = {
  async countAudience(audience: Audience, minDays: number): Promise<number> {
    const [row] = await sequelize.query<{ total: string }>(
      `SELECT COUNT(*) AS total FROM (${recipientsSql(audience)}) r`,
      { type: QueryTypes.SELECT, replacements: { campaignId: 0, minDays } },
    );
    return Number(row?.total ?? 0);
  },

  async list(): Promise<(CampaignRow & { stats: CampaignStats })[]> {
    const rows = await sequelize.query<CampaignRow>(
      `SELECT ${CAMPAIGN_COLUMNS} FROM "EmailCampaigns" ORDER BY id DESC LIMIT 200`,
      { type: QueryTypes.SELECT },
    );
    const stats = await this.statsFor(rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, stats: stats.get(r.id) ?? emptyStats() }));
  },

  async get(id: number): Promise<(CampaignRow & { stats: CampaignStats }) | null> {
    const [row] = await sequelize.query<CampaignRow>(
      `SELECT ${CAMPAIGN_COLUMNS} FROM "EmailCampaigns" WHERE id = :id`,
      { type: QueryTypes.SELECT, replacements: { id } },
    );
    if (!row) return null;
    const stats = await this.statsFor([id]);
    return { ...row, stats: stats.get(id) ?? emptyStats() };
  },

  async statsFor(ids: number[]): Promise<Map<number, CampaignStats>> {
    const map = new Map<number, CampaignStats>();
    if (!ids.length) return map;
    const rows = await sequelize.query<{ campaignId: number; status: string; total: string }>(
      `SELECT "campaignId", status, COUNT(*) AS total FROM "EmailDeliveries"
       WHERE "campaignId" IN (:ids) GROUP BY "campaignId", status`,
      { type: QueryTypes.SELECT, replacements: { ids } },
    );
    for (const r of rows) {
      const s = map.get(r.campaignId) ?? emptyStats();
      const n = Number(r.total);
      if (r.status === "sent") s.sent += n;
      else if (r.status === "failed") s.failed += n;
      else if (r.status === "skipped") s.skipped += n;
      else s.pending += n;
      map.set(r.campaignId, s);
    }
    const unsubs = await sequelize.query<{ campaignId: number; total: string }>(
      `SELECT "campaignId", COUNT(*) AS total FROM "EmailUnsubscribes" WHERE "campaignId" IN (:ids) GROUP BY "campaignId"`,
      { type: QueryTypes.SELECT, replacements: { ids } },
    );
    for (const u of unsubs) {
      const s = map.get(u.campaignId) ?? emptyStats();
      s.unsubscribed = Number(u.total);
      map.set(u.campaignId, s);
    }
    return map;
  },

  async create(input: CampaignInput, createdBy: number | null): Promise<number> {
    const [row] = await sequelize.query<{ id: number }>(
      `INSERT INTO "EmailCampaigns" (name, subject, preheader, heading, body, "ctaLabel", "ctaUrl", audience, status, "createdBy", "createdAt", "updatedAt")
       VALUES (:name, :subject, :preheader, :heading, :body, :ctaLabel, :ctaUrl, :audience, 'draft', :createdBy, NOW(), NOW())
       RETURNING id`,
      { type: QueryTypes.SELECT, replacements: { ...input, createdBy } },
    );
    return row.id;
  },

  /** Solo borradores. Devuelve false si no existe o ya no es borrador. */
  async updateDraft(id: number, input: CampaignInput): Promise<boolean> {
    const rows = await sequelize.query<{ id: number }>(
      `UPDATE "EmailCampaigns" SET name = :name, subject = :subject, preheader = :preheader, heading = :heading,
         body = :body, "ctaLabel" = :ctaLabel, "ctaUrl" = :ctaUrl, audience = :audience, "updatedAt" = NOW()
       WHERE id = :id AND status = 'draft' RETURNING id`,
      { type: QueryTypes.SELECT, replacements: { ...input, id } },
    );
    return rows.length > 0;
  },

  async deleteDraft(id: number): Promise<boolean> {
    const rows = await sequelize.query<{ id: number }>(
      `DELETE FROM "EmailCampaigns" WHERE id = :id AND status = 'draft' RETURNING id`,
      { type: QueryTypes.SELECT, replacements: { id } },
    );
    return rows.length > 0;
  },

  /**
   * Borrador -> enviando: arma la cola en una transacción. Si la cantidad de destinatarios
   * no coincide con la que confirmó el admin, no cambia nada.
   */
  async startDraft(id: number, minDays: number, confirmCount: number): Promise<{ ok: true; total: number } | { ok: false; reason: string; total?: number }> {
    try {
      return await this.startDraftTx(id, minDays, confirmCount);
    } catch (error) {
      // Revertido por la transacción: la cola no queda a medio armar.
      if (error instanceof StartAborted) return { ok: false, reason: error.reason, total: error.total };
      throw error;
    }
  },

  async startDraftTx(id: number, minDays: number, confirmCount: number): Promise<{ ok: true; total: number } | { ok: false; reason: string; total?: number }> {
    return sequelize.transaction(async (transaction: Transaction) => {
      const [campaign] = await sequelize.query<{ audience: Audience; status: string }>(
        `SELECT audience, status FROM "EmailCampaigns" WHERE id = :id FOR UPDATE`,
        { type: QueryTypes.SELECT, replacements: { id }, transaction },
      );
      if (!campaign) return { ok: false, reason: "not_found" };
      if (campaign.status !== "draft") return { ok: false, reason: "not_draft" };
      await sequelize.query(
        `INSERT INTO "EmailDeliveries" ("campaignId", "userId", email, status, "createdAt")
         SELECT :campaignId, r."userId", r.email, 'pending', NOW() FROM (${recipientsSql(campaign.audience)}) r`,
        { replacements: { campaignId: id, minDays }, transaction },
      );
      const [count] = await sequelize.query<{ total: string }>(
        `SELECT COUNT(*) AS total FROM "EmailDeliveries" WHERE "campaignId" = :id`,
        { type: QueryTypes.SELECT, replacements: { id }, transaction },
      );
      const total = Number(count?.total ?? 0);
      if (total === 0) throw new StartAborted("empty", 0);
      if (total !== confirmCount) throw new StartAborted("count_mismatch", total);
      await sequelize.query(
        `UPDATE "EmailCampaigns" SET status = 'sending', "totalRecipients" = :total, "startedAt" = NOW(), "updatedAt" = NOW() WHERE id = :id`,
        { replacements: { id, total }, transaction },
      );
      return { ok: true, total };
    });
  },

  async setStatus(id: number, from: string[], to: string): Promise<boolean> {
    const rows = await sequelize.query<{ id: number }>(
      `UPDATE "EmailCampaigns" SET status = :to, "updatedAt" = NOW(),
         "finishedAt" = CASE WHEN :to IN ('canceled', 'completed') THEN NOW() ELSE "finishedAt" END
       WHERE id = :id AND status IN (:from) RETURNING id`,
      { type: QueryTypes.SELECT, replacements: { id, from, to } },
    );
    if (rows.length && to === "canceled") {
      await sequelize.query(
        `UPDATE "EmailDeliveries" SET status = 'skipped', error = 'campaña cancelada' WHERE "campaignId" = :id AND status = 'pending'`,
        { replacements: { id } },
      );
    }
    return rows.length > 0;
  },

  // ---- Cola de envío ----

  async sentInLast24h(): Promise<number> {
    const [row] = await sequelize.query<{ total: string }>(
      `SELECT COUNT(*) AS total FROM "EmailDeliveries" WHERE status = 'sent' AND "sentAt" > NOW() - INTERVAL '24 hours'`,
      { type: QueryTypes.SELECT },
    );
    return Number(row?.total ?? 0);
  },

  /** Filas que quedaron "processing" por un corte: se marcan fallidas (no se reenvían). */
  async failStaleClaims(): Promise<void> {
    await sequelize.query(
      `UPDATE "EmailDeliveries" SET status = 'failed', error = 'envío interrumpido'
       WHERE status = 'processing' AND "claimedAt" < NOW() - INTERVAL '15 minutes'`,
    );
  },

  async claimBatch(limit: number) {
    return sequelize.query<{ id: string; campaignId: number; userId: number | null; email: string; attempts: number }>(
      `UPDATE "EmailDeliveries" SET status = 'processing', "claimedAt" = NOW()
       WHERE status = 'pending' AND id IN (
         SELECT d.id FROM "EmailDeliveries" d JOIN "EmailCampaigns" c ON c.id = d."campaignId"
         WHERE d.status = 'pending' AND c.status = 'sending' ORDER BY d.id LIMIT :limit)
       RETURNING id, "campaignId", "userId", email, attempts`,
      { type: QueryTypes.SELECT, replacements: { limit } },
    );
  },

  async campaignsByIds(ids: number[]): Promise<Map<number, CampaignRow>> {
    const map = new Map<number, CampaignRow>();
    if (!ids.length) return map;
    const rows = await sequelize.query<CampaignRow>(
      `SELECT ${CAMPAIGN_COLUMNS} FROM "EmailCampaigns" WHERE id IN (:ids)`,
      { type: QueryTypes.SELECT, replacements: { ids } },
    );
    for (const r of rows) map.set(r.id, r);
    return map;
  },

  async firstNames(userIds: number[]): Promise<Map<number, string | null>> {
    const map = new Map<number, string | null>();
    if (!userIds.length) return map;
    const rows = await sequelize.query<{ id: number; name: string | null }>(
      `SELECT id, name FROM "Users" WHERE id IN (:ids)`,
      { type: QueryTypes.SELECT, replacements: { ids: userIds } },
    );
    for (const r of rows) map.set(r.id, r.name);
    return map;
  },

  /** Otro mail ya enviado a esa dirección hace menos de minDays días (se vuelve a mirar al enviar). */
  async sentRecently(email: string, minDays: number, exceptId: string): Promise<boolean> {
    if (minDays <= 0) return false;
    const rows = await sequelize.query(
      `SELECT 1 FROM "EmailDeliveries" WHERE email = :email AND id <> :exceptId AND status = 'sent'
         AND "sentAt" > NOW() - :minDays * INTERVAL '1 day' LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { email, minDays, exceptId } },
    );
    return rows.length > 0;
  },

  async isUnsubscribed(email: string): Promise<boolean> {
    const rows = await sequelize.query(`SELECT 1 FROM "EmailUnsubscribes" WHERE email = :email LIMIT 1`, {
      type: QueryTypes.SELECT,
      replacements: { email },
    });
    return rows.length > 0;
  },

  async markDelivery(
    id: string,
    status: "sent" | "failed" | "skipped" | "pending",
    fields: { error?: string | null; messageId?: string | null; countAttempt?: boolean } = {},
  ) {
    await sequelize.query(
      `UPDATE "EmailDeliveries" SET status = :status, error = :error, "providerMessageId" = :messageId,
         attempts = attempts + :inc,
         "sentAt" = CASE WHEN :status = 'sent' THEN NOW() ELSE "sentAt" END,
         "claimedAt" = CASE WHEN :status = 'pending' THEN NULL ELSE "claimedAt" END
       WHERE id = :id`,
      {
        replacements: {
          id,
          status,
          error: fields.error ? fields.error.slice(0, 300) : null,
          messageId: fields.messageId ?? null,
          inc: fields.countAttempt ? 1 : 0,
        },
      },
    );
  },

  /** Problema de la cuenta del proveedor: se pausan todas las campañas en curso. */
  async pauseAllSending(): Promise<void> {
    await sequelize.query(`UPDATE "EmailCampaigns" SET status = 'paused', "updatedAt" = NOW() WHERE status = 'sending'`);
  },

  async completeFinishedCampaigns(): Promise<void> {
    await sequelize.query(
      `UPDATE "EmailCampaigns" c SET status = 'completed', "finishedAt" = NOW(), "updatedAt" = NOW()
       WHERE c.status = 'sending' AND NOT EXISTS (
         SELECT 1 FROM "EmailDeliveries" d WHERE d."campaignId" = c.id AND d.status IN ('pending', 'processing'))`,
    );
  },

  // ---- Bajas ----

  async deliveryForUnsubscribe(id: number) {
    const [row] = await sequelize.query<{ id: string; campaignId: number; userId: number | null; email: string }>(
      `SELECT id, "campaignId", "userId", email FROM "EmailDeliveries" WHERE id = :id`,
      { type: QueryTypes.SELECT, replacements: { id } },
    );
    return row ?? null;
  },

  /** Idempotente: si ya estaba dado de baja no hace nada. */
  async unsubscribe(email: string, userId: number | null, campaignId: number | null, source: string): Promise<void> {
    await sequelize.query(
      `INSERT INTO "EmailUnsubscribes" (email, "userId", "campaignId", source, "createdAt")
       SELECT :email, :userId, :campaignId, :source, NOW()
       WHERE NOT EXISTS (SELECT 1 FROM "EmailUnsubscribes" WHERE email = :email)`,
      { replacements: { email, userId, campaignId, source } },
    ).catch((error: any) => {
      // Dos clics simultáneos: la PK evita el duplicado; no es un error para el usuario.
      if (error?.name !== "SequelizeUniqueConstraintError") throw error;
    });
    await sequelize.query(
      `UPDATE "EmailDeliveries" SET status = 'skipped', error = 'dado de baja' WHERE email = :email AND status = 'pending'`,
      { replacements: { email } },
    );
  },
};

class StartAborted extends Error {
  constructor(readonly reason: string, readonly total: number) {
    super(reason);
  }
}

const emptyStats = (): CampaignStats => ({ pending: 0, sent: 0, failed: 0, skipped: 0, unsubscribed: 0 });
