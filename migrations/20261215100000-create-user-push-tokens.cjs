'use strict';

/**
 * UserPushTokens: un token FCM por dispositivo (antes había uno solo por usuario en
 * Users.fcmToken y la push llegaba únicamente al último dispositivo que abrió la app).
 * Un token pertenece a una sola cuenta (índice único): si otra cuenta se loguea en el
 * mismo dispositivo, el token pasa a ella. Users.fcmToken se sigue llenando con el
 * último token (métricas, campañas de mail y versiones viejas del backend lo leen).
 *
 * Backfill: los tokens actuales de Users.fcmToken que tienen forma de token FCM (sin
 * puntos: hubo JWT del foro guardados por error). Si dos cuentas comparten token, se
 * queda la que lo registró último. Compatible con Postgres 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.tableExists('UserPushTokens'))) {
      await queryInterface.createTable('UserPushTokens', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        token: { type: Sequelize.TEXT, allowNull: false },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        lastSeenAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('UserPushTokens', ['token'], {
        name: 'user_push_tokens_token_unique',
        unique: true,
      });
      await queryInterface.addIndex('UserPushTokens', ['userId', 'lastSeenAt'], {
        name: 'user_push_tokens_user_seen_idx',
      });
    }

    await queryInterface.sequelize.query(`
      INSERT INTO "UserPushTokens" ("userId", token, "createdAt", "lastSeenAt")
      SELECT u.id, u."fcmToken", u."updatedAt", u."updatedAt"
        FROM "Users" u
       WHERE u."fcmToken" IS NOT NULL
         AND length(u."fcmToken") BETWEEN 20 AND 4096
         AND u."fcmToken" ~ '^[A-Za-z0-9:_-]+$'
         AND NOT EXISTS (
           SELECT 1 FROM "Users" o
            WHERE o."fcmToken" = u."fcmToken"
              AND (o."updatedAt" > u."updatedAt" OR (o."updatedAt" = u."updatedAt" AND o.id > u.id))
         )
         AND NOT EXISTS (SELECT 1 FROM "UserPushTokens" t WHERE t.token = u."fcmToken")
    `);

    // Token compartido por dos cuentas (logout + login de otra en el mismo teléfono): queda
    // solo en la que lo registró último, para que la otra no reciba sus avisos en ese dispositivo.
    await queryInterface.sequelize.query(`
      UPDATE "Users" u SET "fcmToken" = NULL
        FROM "UserPushTokens" t
       WHERE t.token = u."fcmToken" AND t."userId" <> u.id
    `);

    // JWT del foro que la app guardaba como token push (bug del alta): no son tokens y no deben quedar en la base.
    await queryInterface.sequelize.query(`
      UPDATE "Users" SET "fcmToken" = NULL
       WHERE "fcmToken" IS NOT NULL AND "fcmToken" !~ '^[A-Za-z0-9:_-]+$'
    `);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('UserPushTokens');
  },
};
