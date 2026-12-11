import { QueryTypes } from "sequelize";
import { sequelize } from "../../../../server/DbConnection.js";
import type {
  AppleNotificationClaim,
  IAppleNotificationStore,
} from "../../core/repository/IAppleNotificationStore.js";

/** Una reserva "processing" más vieja que esto se considera abandonada (proceso caído). */
const STALE_CLAIM_MINUTES = 5;

const isUniqueViolation = (error: any): boolean =>
  error?.name === "SequelizeUniqueConstraintError" ||
  error?.original?.code === "23505" ||
  error?.parent?.code === "23505";

/**
 * Tabla "AppleServerNotifications" con SQL compatible con PostgreSQL 9.2
 * (sin ON CONFLICT: la unicidad del UUID la garantiza el índice único).
 */
export const AppleNotificationStore = (): IAppleNotificationStore => ({
  async claim(claim: AppleNotificationClaim) {
    try {
      await sequelize.query(
        `INSERT INTO "AppleServerNotifications"
           ("notificationUUID", "notificationType", subtype, "originalTransactionId",
            environment, "signedDate", outcome, "createdAt", "updatedAt")
         VALUES (:uuid, :type, :subtype, :otid, :environment, :signedDate, 'processing', NOW(), NOW())`,
        {
          type: QueryTypes.INSERT,
          replacements: {
            uuid: claim.notificationUUID,
            type: claim.notificationType,
            subtype: claim.subtype,
            otid: claim.originalTransactionId,
            environment: claim.environment,
            signedDate: claim.signedDate,
          },
        },
      );
      return "claimed";
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    // Ya existe: solo se retoma si quedó colgada en "processing".
    const [, affected] = (await sequelize.query(
      `UPDATE "AppleServerNotifications"
          SET "updatedAt" = NOW()
        WHERE "notificationUUID" = :uuid
          AND outcome = 'processing'
          AND "updatedAt" < NOW() - INTERVAL '${STALE_CLAIM_MINUTES} minutes'`,
      { type: QueryTypes.UPDATE, replacements: { uuid: claim.notificationUUID } },
    )) as unknown as [unknown, number];
    return Number(affected) > 0 ? "claimed" : "duplicate";
  },

  async finish(notificationUUID, outcome) {
    await sequelize.query(
      `UPDATE "AppleServerNotifications" SET outcome = :outcome, "updatedAt" = NOW()
        WHERE "notificationUUID" = :uuid`,
      { type: QueryTypes.UPDATE, replacements: { uuid: notificationUUID, outcome } },
    );
  },

  async release(notificationUUID) {
    await sequelize.query(
      `DELETE FROM "AppleServerNotifications"
        WHERE "notificationUUID" = :uuid AND outcome = 'processing'`,
      { type: QueryTypes.DELETE, replacements: { uuid: notificationUUID } },
    );
  },

  async latestAppliedSignedDate(originalTransactionId) {
    const rows = (await sequelize.query(
      `SELECT MAX("signedDate") AS latest FROM "AppleServerNotifications"
        WHERE "originalTransactionId" = :otid AND outcome = 'applied'`,
      { type: QueryTypes.SELECT, replacements: { otid: originalTransactionId } },
    )) as Array<{ latest: string | number | null }>;
    const latest = rows[0]?.latest;
    return latest == null ? null : Number(latest);
  },
});
