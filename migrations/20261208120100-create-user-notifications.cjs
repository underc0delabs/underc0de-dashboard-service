'use strict';

const { ensureIndex } = require('../scripts/migration-helpers.cjs');

/**
 * Bandeja de notificaciones de cada usuario de la app.
 * GET /notifications lista por userId + createdAt; el índice parcial acelera el conteo de no leídas.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.tableExists('UserNotifications'))) {
      await queryInterface.createTable('UserNotifications', {
        id: {
          allowNull: false,
          autoIncrement: true,
          primaryKey: true,
          type: Sequelize.INTEGER,
        },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        campaignId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'PushNotifications', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        type: {
          type: Sequelize.STRING(40),
          allowNull: false,
        },
        title: {
          type: Sequelize.STRING(200),
          allowNull: false,
        },
        body: {
          type: Sequelize.TEXT,
          allowNull: false,
        },
        data: {
          type: Sequelize.JSONB,
          allowNull: false,
          defaultValue: {},
        },
        readAt: {
          type: Sequelize.DATE,
          allowNull: true,
        },
        createdAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.fn('NOW'),
        },
        updatedAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.fn('NOW'),
        },
      });
    }

    await ensureIndex(queryInterface, 'UserNotifications', ['userId', 'createdAt'], {
      name: 'user_notifications_user_created_idx',
    });
    await ensureIndex(queryInterface, 'UserNotifications', ['userId'], {
      name: 'user_notifications_unread_idx',
      where: { readAt: null },
    });
    await ensureIndex(queryInterface, 'UserNotifications', ['campaignId'], {
      name: 'user_notifications_campaign_idx',
    });
  },

  async down(queryInterface) {
    if (await queryInterface.tableExists('UserNotifications')) {
      await queryInterface.dropTable('UserNotifications');
    }
  },
};
