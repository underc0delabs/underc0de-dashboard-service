'use strict';

const { ensureIndex } = require('../scripts/migration-helpers.cjs');

/**
 * Recordatorios (push) de checkout de PRO abandonado. Una fila por checkout PENDING recordado:
 * el UNIQUE de subscriptionPlanId hace idempotente el envío aunque el cron corra dos veces o en
 * dos procesos (la fila se inserta antes de enviar; si ya existe, no se envía). Con sentAt se
 * aplica el máximo de 1 recordatorio por usuario cada 30 días y se mide la conversión
 * (pagó después de sentAt). Sin datos personales. Compatible con PostgreSQL 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes('ProCheckoutReminders')) {
      await queryInterface.createTable('ProCheckoutReminders', {
        id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        subscriptionPlanId: { type: Sequelize.INTEGER, allowNull: false, unique: true },
        sentAt: { type: Sequelize.DATE, allowNull: false },
        /** claimed | sent | inbox_only | failed | skipped */
        outcome: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'claimed' },
        campaignId: { type: Sequelize.INTEGER, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    }
    await ensureIndex(queryInterface, 'ProCheckoutReminders', ['userId', 'sentAt'], {
      name: 'pro_checkout_reminders_user_sent_at',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('ProCheckoutReminders');
  },
};
