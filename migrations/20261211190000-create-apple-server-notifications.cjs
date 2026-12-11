'use strict';

const { ensureIndex } = require('../scripts/migration-helpers.cjs');

/**
 * Notificaciones de App Store Server Notifications V2 recibidas: idempotencia por
 * notificationUUID (Apple reintenta) y orden por signedDate para cada suscripción.
 * No guarda el payload ni datos personales. Compatible con PostgreSQL 9.2
 * (UNIQUE inline e índices simples; nada de ON CONFLICT ni JSONB).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes('AppleServerNotifications')) {
      await queryInterface.createTable('AppleServerNotifications', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        notificationUUID: { type: Sequelize.STRING(36), allowNull: false, unique: true },
        notificationType: { type: Sequelize.STRING(64), allowNull: false },
        subtype: { type: Sequelize.STRING(64), allowNull: true },
        originalTransactionId: { type: Sequelize.STRING(64), allowNull: true },
        environment: { type: Sequelize.STRING(16), allowNull: true },
        signedDate: { type: Sequelize.BIGINT, allowNull: false },
        outcome: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'processing' },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    }
    await ensureIndex(queryInterface, 'AppleServerNotifications', ['originalTransactionId', 'outcome'], {
      name: 'apple_server_notifications_otid_outcome',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('AppleServerNotifications');
  },
};
