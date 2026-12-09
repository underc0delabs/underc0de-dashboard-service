'use strict';

/**
 * Mails de reactivación: campañas, una fila por destinatario (cola + historial) y bajas.
 * Compatible con Postgres 9.2 (sin ON CONFLICT ni SKIP LOCKED: la cola se reclama con
 * UPDATE ... WHERE status = 'pending' RETURNING).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = await queryInterface.showAllTables();

    if (!tables.includes('EmailCampaigns')) {
      await queryInterface.createTable('EmailCampaigns', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        name: { type: Sequelize.STRING(120), allowNull: false },
        subject: { type: Sequelize.STRING(160), allowNull: false },
        preheader: { type: Sequelize.STRING(200), allowNull: true },
        heading: { type: Sequelize.STRING(160), allowNull: false },
        body: { type: Sequelize.TEXT, allowNull: false },
        ctaLabel: { type: Sequelize.STRING(60), allowNull: true },
        ctaUrl: { type: Sequelize.STRING(500), allowNull: true },
        audience: { type: Sequelize.STRING(30), allowNull: false },
        status: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'draft' },
        createdBy: { type: Sequelize.INTEGER, allowNull: true },
        totalRecipients: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        startedAt: { type: Sequelize.DATE, allowNull: true },
        finishedAt: { type: Sequelize.DATE, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
        updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    }

    if (!tables.includes('EmailDeliveries')) {
      await queryInterface.createTable('EmailDeliveries', {
        id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true, allowNull: false },
        campaignId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'EmailCampaigns', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        userId: { type: Sequelize.INTEGER, allowNull: true },
        email: { type: Sequelize.STRING(254), allowNull: false },
        status: { type: Sequelize.STRING(12), allowNull: false, defaultValue: 'pending' },
        error: { type: Sequelize.STRING(300), allowNull: true },
        providerMessageId: { type: Sequelize.STRING(200), allowNull: true },
        attempts: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        claimedAt: { type: Sequelize.DATE, allowNull: true },
        sentAt: { type: Sequelize.DATE, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
      await queryInterface.addIndex('EmailDeliveries', ['campaignId', 'email'], {
        unique: true,
        name: 'email_deliveries_campaign_email_uq',
      });
      await queryInterface.addIndex('EmailDeliveries', ['status', 'campaignId'], {
        name: 'email_deliveries_status_idx',
      });
      await queryInterface.addIndex('EmailDeliveries', ['email', 'sentAt'], {
        name: 'email_deliveries_email_sent_idx',
      });
    }

    if (!tables.includes('EmailUnsubscribes')) {
      await queryInterface.createTable('EmailUnsubscribes', {
        email: { type: Sequelize.STRING(254), primaryKey: true, allowNull: false },
        userId: { type: Sequelize.INTEGER, allowNull: true },
        campaignId: { type: Sequelize.INTEGER, allowNull: true },
        source: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'link' },
        createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('EmailUnsubscribes');
    await queryInterface.dropTable('EmailDeliveries');
    await queryInterface.dropTable('EmailCampaigns');
  },
};
