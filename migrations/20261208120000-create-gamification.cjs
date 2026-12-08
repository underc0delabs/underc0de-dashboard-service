'use strict';

/**
 * Gamificación:
 * - UserBadges: insignias otorgadas (el catálogo vive en código, ver
 *   src/modules/gamification/core/domain/badgeCatalog.ts). Único por
 *   (userId, badgeId) para que la evaluación sea idempotente.
 * - UserActivityDays: un registro por usuario y día (hora de Argentina) en que
 *   abrió la app con sesión. Base de las rachas y de los puntos del ranking.
 *   forumLevel guarda el nivel 1–4 del foro de ese día (si la app mandó el
 *   token del foro), para mostrarlo en el ranking sin consultar al foro.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.tableExists('UserBadges'))) {
      await queryInterface.createTable('UserBadges', {
        id: {
          allowNull: false,
          primaryKey: true,
          type: Sequelize.UUID,
          defaultValue: Sequelize.UUIDV4,
        },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        badgeId: {
          type: Sequelize.STRING(64),
          allowNull: false,
        },
        awardedAt: {
          type: Sequelize.DATE,
          allowNull: false,
        },
        createdAt: {
          allowNull: false,
          type: Sequelize.DATE,
        },
        updatedAt: {
          allowNull: false,
          type: Sequelize.DATE,
        },
      });
      await queryInterface.addIndex('UserBadges', ['userId', 'badgeId'], {
        unique: true,
        name: 'user_badges_user_badge_unique',
      });
      await queryInterface.addIndex('UserBadges', ['awardedAt'], {
        name: 'user_badges_awarded_at_idx',
      });
    }

    if (!(await queryInterface.tableExists('UserActivityDays'))) {
      await queryInterface.createTable('UserActivityDays', {
        id: {
          allowNull: false,
          primaryKey: true,
          type: Sequelize.UUID,
          defaultValue: Sequelize.UUIDV4,
        },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        day: {
          type: Sequelize.DATEONLY,
          allowNull: false,
        },
        forumLevel: {
          type: Sequelize.SMALLINT,
          allowNull: true,
        },
        createdAt: {
          allowNull: false,
          type: Sequelize.DATE,
        },
        updatedAt: {
          allowNull: false,
          type: Sequelize.DATE,
        },
      });
      await queryInterface.addIndex('UserActivityDays', ['userId', 'day'], {
        unique: true,
        name: 'user_activity_days_user_day_unique',
      });
      await queryInterface.addIndex('UserActivityDays', ['day'], {
        name: 'user_activity_days_day_idx',
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('UserActivityDays');
    await queryInterface.dropTable('UserBadges');
  },
};
