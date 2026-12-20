'use strict';

/**
 * Moderadores del feed desde la app.
 *
 * FeedModerators: usuarios de la app (Users.id) que pueden editar y borrar contenido ajeno
 * del feed desde la app. El rol se lee de esta tabla en cada request; no sale del token ni
 * de datos que el usuario controle. createdBy es el AdminUsers.id que lo dio (null = semilla).
 * Solo se escribe desde el panel (rol Admin): ninguna ruta de la app la toca.
 *
 * FeedModerationLogs: auditoría de cada acción de un moderador desde la app (AdminMemberAudits
 * exige un AdminUser, por eso va aparte). Sin FK a Users a propósito: el registro sobrevive
 * aunque se borre la cuenta del moderador o del autor.
 *
 * Semilla: el usuario 1 (ANTRAX, dueño de Underc0de) si existe. Postgres 9.2: sin ON CONFLICT.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.tableExists('FeedModerators'))) {
      await queryInterface.createTable('FeedModerators', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        appUserId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        createdBy: { type: Sequelize.INTEGER, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('FeedModerators', ['appUserId'], { name: 'feed_moderators_user_uniq', unique: true });
    }

    if (!(await queryInterface.tableExists('FeedModerationLogs'))) {
      await queryInterface.createTable('FeedModerationLogs', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        moderatorUserId: { type: Sequelize.INTEGER, allowNull: false },
        source: { type: Sequelize.STRING(16), allowNull: false },
        action: { type: Sequelize.STRING(64), allowNull: false },
        targetType: { type: Sequelize.STRING(16), allowNull: false },
        targetId: { type: Sequelize.INTEGER, allowNull: false },
        authorUserId: { type: Sequelize.INTEGER, allowNull: true },
        payloadJson: { type: Sequelize.JSON, allowNull: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('FeedModerationLogs', ['createdAt'], { name: 'feed_moderation_logs_created_idx' });
      await queryInterface.addIndex('FeedModerationLogs', ['moderatorUserId'], { name: 'feed_moderation_logs_moderator_idx' });
    }

    await queryInterface.sequelize.query(
      `INSERT INTO "FeedModerators" ("appUserId", "createdBy", "createdAt")
        SELECT u.id, NULL, NOW() FROM "Users" u
        WHERE u.id = 1 AND NOT EXISTS (SELECT 1 FROM "FeedModerators" m WHERE m."appUserId" = u.id)`,
    );
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FeedModerationLogs');
    await queryInterface.dropTable('FeedModerators');
  },
};
