'use strict';

/**
 * Gamificación:
 * - UserBadges: insignias otorgadas (el catálogo vive en código, ver
 *   src/modules/gamification/core/domain/badgeCatalog.ts). Único por
 *   (userId, badgeId) para que la evaluación sea idempotente.
 * - Rachas y ranking reutilizan "UserDailyActivity" (migración
 *   20261208120300-create-user-daily-activity, la llena el jwtValidator). Acá
 *   solo se le agrega "forumLevel": nivel 1–4 del foro de ese día (si la app
 *   mandó el token del foro), para mostrarlo en el ranking sin consultar al foro.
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

    const activity = await queryInterface.describeTable('UserDailyActivity');
    if (!activity.forumLevel) {
      await queryInterface.addColumn('UserDailyActivity', 'forumLevel', {
        type: Sequelize.SMALLINT,
        allowNull: true,
      });
    }
  },

  async down(queryInterface) {
    const activity = await queryInterface.describeTable('UserDailyActivity').catch(() => null);
    if (activity && activity.forumLevel) {
      await queryInterface.removeColumn('UserDailyActivity', 'forumLevel');
    }
    await queryInterface.dropTable('UserBadges');
  },
};
