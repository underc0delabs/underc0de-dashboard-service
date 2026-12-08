'use strict';

const { ensureColumn, ensureIndex } = require('../scripts/migration-helpers.cjs');

/**
 * PushNotifications pasa a ser el historial de envíos (campañas): manuales desde el panel
 * y automáticos (sorteos, beneficios, eventos). La bandeja de cada usuario vive en
 * UserNotifications.
 *
 * - type / targetId: tipo de notificación y entidad (sorteo, comercio, evento, topic).
 * - source: manual | auto.
 * - dedupeKey (único): marca de los disparadores automáticos para no repetir envíos
 *   (p. ej. raffle_closing:<id>).
 * - contadores: destinatarios, push enviados/fallidos y tokens inválidos limpiados.
 * - createdBy pasa a ser opcional (los automáticos no tienen admin).
 * - message pasa a TEXT (el cuerpo puede superar 255 caracteres).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = 'PushNotifications';

    await ensureColumn(queryInterface, Sequelize, table, 'type', {
      type: Sequelize.STRING(40),
      allowNull: false,
      defaultValue: 'generic',
    });
    await ensureColumn(queryInterface, Sequelize, table, 'targetId', {
      type: Sequelize.STRING(100),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, table, 'audienceUserIds', {
      type: Sequelize.JSONB,
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, table, 'source', {
      type: Sequelize.STRING(20),
      allowNull: false,
      defaultValue: 'manual',
    });
    await ensureColumn(queryInterface, Sequelize, table, 'dedupeKey', {
      type: Sequelize.STRING(200),
      allowNull: true,
    });
    for (const column of [
      'recipientCount',
      'pushSentCount',
      'pushFailedCount',
      'invalidTokensRemoved',
    ]) {
      await ensureColumn(queryInterface, Sequelize, table, column, {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      });
    }

    await queryInterface.changeColumn(table, 'message', {
      type: Sequelize.TEXT,
      allowNull: false,
    });
    await queryInterface.changeColumn(table, 'createdBy', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    await ensureIndex(queryInterface, table, ['dedupeKey'], {
      name: 'push_notifications_dedupe_key_unique',
      unique: true,
    });
    await ensureIndex(queryInterface, table, ['createdAt'], {
      name: 'push_notifications_created_at_idx',
    });
  },

  async down(queryInterface, Sequelize) {
    const table = 'PushNotifications';
    for (const index of [
      'push_notifications_dedupe_key_unique',
      'push_notifications_created_at_idx',
    ]) {
      try {
        await queryInterface.removeIndex(table, index);
      } catch (error) {
        // puede no existir
      }
    }
    for (const column of [
      'type',
      'targetId',
      'audienceUserIds',
      'source',
      'dedupeKey',
      'recipientCount',
      'pushSentCount',
      'pushFailedCount',
      'invalidTokensRemoved',
    ]) {
      const d = await queryInterface.describeTable(table);
      if (d[column]) await queryInterface.removeColumn(table, column);
    }
    // createdBy y message no se revierten: volver a NOT NULL / VARCHAR(255) podría fallar
    // con filas de envíos automáticos o cuerpos largos.
  },
};
